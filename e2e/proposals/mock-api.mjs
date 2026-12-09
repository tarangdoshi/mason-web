// Synthetic stand-in for the mason-api proposal endpoints (docs/proposals.md), for Playwright only.
// Run with `node --import tsx` so it prices with the same engine as the staff screen's offline copy
// (lib/proposals/pricing.ts, itself checked against the API engine's own outputs). Prices are made up:
// every item ₹1,000 a unit, manpower & shipping ₹5,750 (synthetic: the 15 default units then price at ₹24,999 as
// before the nearest rounding), totals rounded to the nearest …999 (mason-api #57).
// Items as mason-api #58: Long/Short vertical grab bar, a proposal-level grab-bar colour, Accept needs it.
import { createServer } from "node:http";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { priceProposal, DEFAULT_PRICING_CONFIG as API_DEFAULT_CONFIG } from "../../lib/proposals/pricing.ts";
import { canonicalOf, isGrabBar, isGrabBarColour, optionHasGrabBar, PROPOSAL_ITEM_KEYS } from "../../lib/proposals/components.ts";

const DEFAULT_PRICING_CONFIG = { ...API_DEFAULT_CONFIG, manpower: { kind: "fixed", amountPaise: 575_000 } };
const port = Number(process.env.MOCK_API_PORT || 4410);
const staff = {
  "e2e-admin": { id: "00000000-0000-4000-8000-000000000001", fullName: "Test Admin", email: "admin@example.test", role: "ADMIN" },
  "e2e-agent": { id: "00000000-0000-4000-8000-000000000002", fullName: "Test Agent", email: "agent@example.test", role: "AGENT" }
};
const proposals = new Map();
const log = [];
let failNextPrice = false; // POST /__fail-next-price → the next price call answers 503
let dateSupport = false; // POST /__date-support → behave as if the API stores proposalDate
// Like zod's default object parsing in mason-api: unknown keys are dropped.
const known = (body) => {
  const { proposalDate, ...rest } = body ?? {};
  return dateSupport ? { ...rest, proposalDate } : rest;
};
const priceList = {
  version: "synthetic01",
  entries: [
    ...PROPOSAL_ITEM_KEYS.map((component) => ({ component, variant: null, unitPaise: 100_000 })),
    { component: "angled-grab-bar", variant: "Left hand", unitPaise: 100_000 }
  ]
};
let priceListAvailable = true; // POST /__no-price-list → the price-list read answers 503 PRICE_LIST_UNAVAILABLE
let priceDelta = 0; // POST /__price-delta {paise} → the server list differs from the tablet's (re-priced on sync)
let failNextPatch = false; // POST /__fail-next-patch → the next PATCH answers 500 (a passing server error)
// Idempotency-Key, as mason-api src/proposals/idempotency.ts: per staff user; a 2xx is stored and replayed for the same
// route + request; the same key on a different request is 422; a failed request releases its key.
const idempotent = new Map();
let loseNext = null; // POST /__lose-next {route} → that write runs, then the connection drops before the answer
let inProgressNext = null; // POST /__in-progress-next {route} → that write answers 409 IDEMPOTENCY_IN_PROGRESS once
let slowNext = null; // POST /__slow-next {route, ms} → that write answers after ms (once)
let agentAssigned = true; // POST /__agent-unassigned → agent Accept answers 403 NOT_ASSIGNED
let collectionGuard = false; // POST /__collection-guard → Accept answers 409 COLLECTION_ON_EARLIER_PROPOSAL
const listEtag = () => `"pl-${createHash("sha256").update(JSON.stringify([priceList, DEFAULT_PRICING_CONFIG])).digest("hex").slice(0, 24)}"`;
let zohoNote = "added"; // POST /__zoho-note {value} → what POST /:id/share reports for the Zoho Note
// As mason-api src/proposals/web-identity.ts: HMAC-SHA256(secret, `${ts}\n${METHOD}\n${path}`), ±300 s.
const signingSecret = (process.env.PROPOSALS_WEB_SIGNING_SECRET ?? "").trim();
function signed(req, path) {
  const ts = req.headers["x-mason-web-ts"];
  const signature = req.headers["x-mason-web-signature"];
  if (signingSecret.length < 32 || typeof ts !== "string" || typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = createHmac("sha256", signingSecret).update(`${ts}\n${req.method}\n${path}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

class PricingRefusal extends Error {}
/** As mason-api's zod schema: item keys (the bare pre-split "vertical-grab-bars" is refused) and the colour. */
function invalidBody(body) {
  if (!body || typeof body !== "object") return null;
  if (body.colour !== undefined && body.colour !== null && !isGrabBarColour(body.colour)) return "Invalid proposal input.";
  if (Array.isArray(body.items) && body.items.some((item) => !PROPOSAL_ITEM_KEYS.includes(item?.component))) return "Invalid proposal input.";
  return null;
}
function price(items) {
  try {
    const list = priceDelta ? { ...priceList, version: "synthetic02", entries: priceList.entries.map((entry) => ({ ...entry, unitPaise: entry.unitPaise + priceDelta })) } : priceList;
    const result = priceProposal(items, list, DEFAULT_PRICING_CONFIG);
    return { essentialTotalPaise: result.essentialTotalPaise, addonTotalPaise: result.addonTotalPaise, priceListVersion: list.version, priceSnapshot: result.snapshot };
  } catch (error) {
    throw new PricingRefusal(error.message);
  }
}

// Customer views (GET /api/v1/public/proposals/:token), made-up names only. Quote B is the 20 Nov quote; the golden
// visual reference is GoldenDec7Example00000.
const view = (displayName, items, essentialPaise, addonPaise, colour = null) => ({ displayName, proposalDate: "2026-11-20", rooms: 1, status: "shared", templateVersion: "v1", totals: { essentialPaise, addonPaise }, colour, items, createdAt: "2026-11-20T10:00:00.000Z" });
const row = (component, tier, qty = 1, variant = null, complimentary = false) => ({ component, canonical: canonicalOf(component), grabBar: isGrabBar(component), state: "recommended", tier, qty, variant, complimentary });
const publicViews = {
  GoldenQuoteB0000000000: view("Mrs Example", [
    row("long-vertical-grab-bar", "essential"), row("short-vertical-grab-bar", "essential"),
    row("angled-grab-bar", "essential"), row("anti-slip-coating", "essential"),
    row("two-way-lock", "addon"), row("emergency-key-box", "addon"),
    { ...row("raised-toilet-seat", "essential"), state: "declined" }
  ], 1_399_900, 1_699_900, "rose_gold"),
  // The golden reference (CTO, 9 Dec): the approved 7 Dec proposal's layout (photo cards) with a made-up customer and
  // synthetic prices. Replaces the 20 Nov reference.
  GoldenDec7Example00000: { ...view("Mrs Example", [
    row("long-vertical-grab-bar", "essential"), row("short-vertical-grab-bar", "essential", 2),
    row("angled-grab-bar", "essential"), row("anti-slip-coating", "essential"),
    row("two-way-lock", "addon"), row("emergency-key-box", "addon")
  ], 1_399_900, 1_699_900, "rose_gold"), proposalDate: "2026-12-07", createdAt: "2026-12-07T10:00:00.000Z" },
  QuoteAExample000000000: view("Mr Example", [
    row("short-vertical-grab-bar", "essential", 2), row("long-vertical-grab-bar", "essential", 1),
    row("folding-bar", "essential"), row("drainage-solution", "essential", 4, null, true), row("slippers-one", "essential", 1, null, true),
    row("shower-stool", "addon"), row("two-way-lock", "addon")
  ], 2_299_900, 2_999_900),
  NoAddonExample00000000: view("Ms Example", [row("anti-slip-coating", "essential")], 899_900, null),
  NoDateExample000000000: { ...view("Mx Example", [row("anti-slip-coating", "essential")], 899_900, null), proposalDate: null },
  // Every component recommended: the longest proposal staff can build.
  AllItemsExample0000000: view("Dr Example", [
    row("long-vertical-grab-bar", "essential", 1), row("short-vertical-grab-bar", "essential", 2), row("angled-grab-bar", "essential"),
    row("folding-bar", "essential"), row("anti-slip-coating", "essential"), row("anti-slip-mat-shower", "essential"),
    row("anti-slip-mat-post-shower", "essential"), row("raised-toilet-seat", "essential"), row("corner-safety", "essential"),
    row("total-support-solution", "essential"), row("drainage-solution", "essential", 4, null, true), row("slippers-one", "essential", 1, null, true),
    row("shower-stool", "addon"), row("two-way-lock", "addon"), row("emergency-key-box", "addon")
  ], 3_499_900, 4_199_900),
  // The largest proposal that still uses the regular density (6 essential cards, 2 add-on cards), every card with
  // a photo or icon at 120×160: the three A4 pages must still hold it.
  RegularMaxExample00000: view("Mrs Example", [
    row("long-vertical-grab-bar", "essential", 1), row("short-vertical-grab-bar", "essential", 2), row("angled-grab-bar", "essential", 1, "Left hand"),
    row("folding-bar", "essential"), row("anti-slip-coating", "essential"), row("corner-safety", "essential", 4),
    row("shower-stool", "addon"), row("two-way-lock", "addon")
  ], 2_599_900, 3_299_900, "black"),
  // Four add-ons: compact 60×80 cards, still sharing page 3 with the next steps (3 pages).
  FourAddonsExample00000: view("Ms Example", [
    row("short-vertical-grab-bar", "essential", 2), row("angled-grab-bar", "essential"), row("folding-bar", "essential"),
    row("anti-slip-coating", "essential"), row("raised-toilet-seat", "essential"), row("corner-safety", "essential"),
    row("shower-stool", "addon"), row("two-way-lock", "addon"), row("emergency-key-box", "addon"), row("anti-slip-mat-shower", "addon")
  ], 2_599_900, 3_299_900),
  // Six add-ons: the add-on gets page 3 to itself at 60×80 and the next steps move to a 4th page.
  SixAddonsExample000000: view("Mr Example", [
    row("short-vertical-grab-bar", "essential", 2), row("angled-grab-bar", "essential"), row("folding-bar", "essential"),
    row("anti-slip-coating", "essential"), row("raised-toilet-seat", "essential"), row("corner-safety", "essential"),
    row("shower-stool", "addon"), row("two-way-lock", "addon"), row("emergency-key-box", "addon"),
    row("anti-slip-mat-shower", "addon"), row("anti-slip-mat-post-shower", "addon"), row("total-support-solution", "addon")
  ], 2_599_900, 3_299_900)
};

const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__log") return send(res, 200, { data: log });
  if (url.pathname === "/__reset") {
    log.length = 0; proposals.clear(); failNextPrice = false; dateSupport = false; priceListAvailable = true; priceDelta = 0; failNextPatch = false; zohoNote = "added";
    idempotent.clear(); loseNext = null; inProgressNext = null; slowNext = null; agentAssigned = true; collectionGuard = false;
    return send(res, 200, {});
  }
  if (url.pathname === "/__no-price-list") { priceListAvailable = false; return send(res, 200, {}); }
  if (url.pathname === "/__price-delta") { priceDelta = Number(body?.paise ?? 0); return send(res, 200, {}); }
  if (url.pathname === "/__fail-next-patch") { failNextPatch = true; return send(res, 200, {}); }
  if (url.pathname === "/__slow-next") { slowNext = { route: String(body?.route ?? ""), ms: Number(body?.ms ?? 3000) }; return send(res, 200, {}); }
  if (url.pathname === "/__lose-next") { loseNext = String(body?.route ?? ""); return send(res, 200, {}); }
  if (url.pathname === "/__in-progress-next") { inProgressNext = String(body?.route ?? ""); return send(res, 200, {}); }
  if (url.pathname === "/__agent-unassigned") { agentAssigned = false; return send(res, 200, {}); }
  if (url.pathname === "/__collection-guard") { collectionGuard = true; return send(res, 200, {}); }
  if (url.pathname === "/__zoho-note") { zohoNote = String(body?.value ?? "added"); return send(res, 200, {}); }
  if (url.pathname === "/__fail-next-price") { failNextPrice = true; return send(res, 200, {}); }
  if (url.pathname === "/__date-support") { dateSupport = true; return send(res, 200, {}); }
  const pub = url.pathname.match(/^\/api\/v1\/public\/proposals\/([^/]+)(\/events)?$/);
  if (pub) {
    const [, token, events] = pub;
    const found = publicViews[token] ?? [...proposals.values()].find((item) => item.shareToken === token && item.status === "SHARED");
    log.push({ method: req.method, path: events ? "/api/v1/public/proposals/:token/events" : "/api/v1/public/proposals/:token", token, body, cookie: req.headers.cookie ?? null, contentType: req.headers["content-type"] ?? null, signed: signed(req, url.pathname), signatureSent: req.headers["x-mason-web-signature"] !== undefined });
    if (!found) return send(res, 404, { error: "Proposal not found." });
    if (events) return send(res, 202, { data: { recorded: true } });
    if (publicViews[token]) return send(res, 200, { data: found });
    return send(res, 200, { data: { displayName: found.displayName, proposalDate: found.proposalDate ?? "2026-11-20", rooms: found.rooms, status: "shared", templateVersion: "v1", totals: { essentialPaise: found.essentialTotalPaise, addonPaise: found.addonTotalPaise }, colour: found.colour ?? null, items: found.items.map((item) => ({ ...item, canonical: canonicalOf(item.component), grabBar: isGrabBar(item.component), complimentary: item.component === "slippers-one" })) } });
  }
  const user = staff[(req.headers.authorization || "").replace("Bearer ", "")];
  if (!user) return send(res, 401, { error: "Unauthorized" });
  const key = req.headers["idempotency-key"];
  const entry = { method: req.method, path: url.pathname, role: user.role, body, idempotencyKey: key ?? null, ifNoneMatch: req.headers["if-none-match"] ?? null };
  log.push(entry);
  if (url.pathname === "/api/v1/internal/auth/me") return send(res, 200, { data: user });

  if (url.pathname === "/api/v1/internal/proposals/price-list" && req.method === "GET") {
    if (!priceListAvailable) return send(res, 503, { error: "Price list unavailable.", code: "PRICE_LIST_UNAVAILABLE" });
    const etag = listEtag();
    const match = req.headers["if-none-match"];
    entry.status = typeof match === "string" && match.split(",").map((value) => value.trim().replace(/^W\//, "")).includes(etag) ? 304 : 200;
    if (entry.status === 304) { res.writeHead(304, { etag, "cache-control": "private, no-cache" }); return res.end(); }
    res.writeHead(200, { "content-type": "application/json", etag, "cache-control": "private, no-cache" });
    return res.end(JSON.stringify({ data: { ...priceList, items: PROPOSAL_ITEM_KEYS.map((key) => ({ key, canonical: canonicalOf(key), grabBar: isGrabBar(key) })), colours: ["black", "gold", "rose_gold", "silver"], config: DEFAULT_PRICING_CONFIG } }));
  }
  const match = url.pathname.match(/^\/api\/v1\/internal\/proposals(?:\/([0-9a-f-]{36}))?(?:\/(price|override|share|accept|lost))?$/);
  if (!match) return send(res, 404, { error: "Not found" });
  const [, id, action] = match;
  const route = !id && req.method === "POST" ? "create" : !action && req.method === "PATCH" ? "save" : ["share", "accept", "lost"].includes(action) && req.method === "POST" ? action : null;
  // POST /__slow-next {route, ms}: the next request on that route answers after a delay (a slow first create).
  if (route && slowNext?.route === route) {
    const { ms } = slowNext;
    slowNext = null;
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (route && key !== undefined) {
    if (typeof key !== "string" || !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return send(res, 400, { error: "Idempotency-Key must be 8–128 letters, digits or _ . : -", code: "INVALID_IDEMPOTENCY_KEY" });
    const hash = createHash("sha256").update(JSON.stringify([route, id ?? null, body ?? null])).digest("hex");
    const stored = idempotent.get(`${user.id}|${key}`);
    if (stored && (stored.route !== route || stored.hash !== hash)) return send(res, 422, { error: "This Idempotency-Key was already used for a different request.", code: "IDEMPOTENCY_KEY_REUSED" });
    if (stored) {
      entry.replayed = true;
      res.writeHead(stored.status, { "content-type": "application/json", "idempotent-replayed": "true" });
      return res.end(JSON.stringify(stored.body));
    }
    if (inProgressNext === route) {
      inProgressNext = null;
      entry.inProgress = true;
      return send(res, 409, { error: "The first request with this Idempotency-Key is still running; retry shortly.", code: "IDEMPOTENCY_IN_PROGRESS" });
    }
    const plain = res;
    const lose = loseNext === route;
    if (lose) loseNext = null;
    // Store a 2xx for replay; a lost answer still stores it (the write committed), then drops the connection.
    res = { writeHead() {}, end() {} };
    const store = (status, data) => {
      if (status >= 200 && status < 300) idempotent.set(`${user.id}|${key}`, { route, hash, status, body: data });
      if (lose) { entry.lost = true; return plain.socket.destroy(); }
      send(plain, status, data);
    };
    return handleWrite(store);
  }
  return handleWrite((status, data) => send(res, status, data));

  function handleWrite(respond) {
  const send = (_res, status, data) => respond(status, data);
  const invalid = invalidBody(body);
  if (invalid && (req.method === "POST" && !id || req.method === "PATCH")) return send(res, 400, { error: invalid, code: "INVALID_INPUT" });
  if (!id && req.method === "POST") {
    const proposal = { id: randomUUID(), status: "DRAFT", shareToken: randomUUID().replace(/-/g, "").slice(0, 22), ...known(body), essentialTotalPaise: null, addonTotalPaise: null, priceListVersion: null, override: null };
    proposals.set(proposal.id, proposal);
    return send(res, 201, { data: proposal });
  }
  const proposal = proposals.get(id);
  if (!proposal) return send(res, 404, { error: "Proposal not found." });
  if (!action && req.method === "GET") return send(res, 200, { data: proposal });
  if (action === "share") {
    if (proposal.status === "LOST") return send(res, 409, { error: "A lost proposal cannot be shared.", code: "PROPOSAL_LOST" });
    if (proposal.essentialTotalPaise === null) return send(res, 409, { error: "Price the proposal before sharing it." });
    if (proposal.status === "DRAFT") proposal.status = "SHARED";
    return send(res, 200, { data: { ...proposal, zohoNote } });
  }
  if (action === "accept") {
    // As mason-api #56: ADMIN always; an AGENT on their own lead at the computed price. SHARED only, idempotent for the same option.
    if (user.role !== "ADMIN" && proposal.override) return send(res, 403, { error: "The price was overridden; only an admin can accept it.", code: "ADMIN_REQUIRED_OVERRIDE" });
    if (user.role !== "ADMIN" && !agentAssigned) return send(res, 403, { error: "This lead is not assigned to you.", code: "NOT_ASSIGNED" });
    if (collectionGuard) return send(res, 409, { error: "A payment has already been collected against an earlier accepted proposal for this lead.", code: "COLLECTION_ON_EARLIER_PROPOSAL" });
    const option = body?.option;
    if (option !== "essential" && option !== "essential_addon") return send(res, 400, { error: "Invalid proposal input." });
    if (proposal.status === "ACCEPTED") {
      if (proposal.acceptedOption !== option) return send(res, 409, { error: "This proposal is already accepted with the other option.", code: "ALREADY_ACCEPTED" });
      return send(res, 200, { data: { proposal, commercialCaseId: proposal.commercialCaseId } });
    }
    if (proposal.status !== "SHARED") return send(res, 409, { error: "Only a shared proposal can be accepted.", code: "NOT_SHARED" });
    if (option === "essential_addon" && proposal.addonTotalPaise === null) return send(res, 422, { error: "This proposal has no Add-on option.", code: "NO_ADDON" });
    if (!proposal.colour && optionHasGrabBar(proposal.items, option)) return send(res, 422, { error: "Choose the grab-bar colour before accepting this option.", code: "COLOUR_REQUIRED" });
    Object.assign(proposal, { status: "ACCEPTED", acceptedOption: option, commercialCaseId: randomUUID() });
    return send(res, 200, { data: { proposal, commercialCaseId: proposal.commercialCaseId } });
  }
  if (action === "lost") {
    const reasons = ["price", "timing", "family_decision", "not_needed", "went_elsewhere", "no_response", "other"];
    if (!reasons.includes(body?.reason) || (body.reason === "other" && !(body.note ?? "").trim())) return send(res, 400, { error: "Invalid proposal input." });
    if (proposal.status === "ACCEPTED") return send(res, 409, { error: "An accepted proposal cannot be marked lost.", code: "ALREADY_ACCEPTED" });
    Object.assign(proposal, { status: "LOST", lost: { reason: body.reason, note: body.note ?? null } });
    return send(res, 200, { data: proposal });
  }
  // As mason-api #58: a PATCH whose body is only {colour} is allowed on a SHARED proposal too (no re-price, link kept).
  const colourOnly = body && Object.keys(body).length > 0 && Object.keys(body).every((name) => name === "colour");
  if (!action && req.method === "PATCH" && !(proposal.status === "DRAFT" || (colourOnly && proposal.status === "SHARED"))) {
    return send(res, 409, { error: colourOnly ? "The colour can be changed only on a draft or shared proposal." : "Only a draft proposal can be edited.", code: "NOT_DRAFT" });
  }
  if (!action && req.method === "PATCH" && failNextPatch) {
    failNextPatch = false;
    return send(res, 500, { error: "Proposal request could not be completed." });
  }
  if (!action && req.method === "PATCH") {
    const repriceNeeded = body.items !== undefined || body.rooms !== undefined;
    Object.assign(proposal, known(body), repriceNeeded ? { essentialTotalPaise: null, addonTotalPaise: null, override: null, priceSnapshot: null } : {});
    return send(res, 200, { data: proposal });
  }
  if (action === "price" && failNextPrice) {
    failNextPrice = false;
    return send(res, 503, { error: "Price list unavailable.", code: "PRICE_LIST_UNAVAILABLE" });
  }
  if (action === "price") {
    if (proposal.status !== "DRAFT") return send(res, 409, { error: "Only a draft proposal can be priced.", code: "NOT_DRAFT" });
    try {
      Object.assign(proposal, price(proposal.items));
    } catch (error) {
      return send(res, 422, { error: error.message, code: "UNKNOWN_PRICE" });
    }
    return send(res, 200, { data: { proposal, essentialRawPaise: 0, addonRawPaise: null } });
  }
  if (action === "override") {
    if (user.role !== "ADMIN") return send(res, 403, { error: "Only an admin can override a proposal price." });
    if (!body?.reason || body.reason.trim().length < 10) return send(res, 400, { error: "Invalid proposal input." });
    proposal.override = { ...body, byStaffId: user.id, at: new Date().toISOString() };
    return send(res, 200, { data: proposal });
  }
  return send(res, 405, { error: "Method not allowed" });
  }
}).listen(port, "127.0.0.1", () => console.log(`mock proposals api on ${port}`));
