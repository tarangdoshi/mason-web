import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "./api";
import { codedMessage, COLOUR_REQUIRED_MESSAGE, idempotencyHeaders } from "./proposals/api-errors";
import { draftBody, initialItems, pricingKey, upgradeDraft, type BuilderDraft } from "./proposals/builder";
import { canonicalOf, colourLine, isGrabBar, itemName, optionHasGrabBar, PROPOSAL_ITEM_KEYS } from "./proposals/components";
import { enqueue, memoryStore, syncQueue, type Executors } from "./proposals/offline/queue";
import { DEFAULT_PRICING_CONFIG, findPriceEntry, priceProposal, roundToNines } from "./proposals/pricing";

/* mason-api #58 (7 Dec): Long/Short vertical grab bar items, the proposal-level grab-bar colour, Accept needing a
   colour, nearest-…999 rounding (#57). */

const draft = (patch: Partial<BuilderDraft> = {}): BuilderDraft => ({ zohoLeadId: "12345", displayName: "Mrs Example", proposalDate: "2026-12-08", rooms: 1, items: initialItems(), colour: null, ...patch });

test("items: 15, Long then Short in place of vertical grab bars; names, canonical and grab-bar flags as the API", () => {
  assert.equal(PROPOSAL_ITEM_KEYS.length, 15);
  assert.deepEqual(PROPOSAL_ITEM_KEYS.slice(0, 3), ["long-vertical-grab-bar", "short-vertical-grab-bar", "angled-grab-bar"]);
  assert.ok(!PROPOSAL_ITEM_KEYS.includes("vertical-grab-bars" as never));
  assert.equal(itemName("short-vertical-grab-bar"), "Short vertical grab bar");
  assert.equal(itemName("vertical-grab-bars"), "Vertical grab bars", "a stored pre-split line still has a name");
  assert.equal(canonicalOf("long-vertical-grab-bar"), "vertical-grab-bars");
  assert.deepEqual(PROPOSAL_ITEM_KEYS.filter(isGrabBar), ["long-vertical-grab-bar", "short-vertical-grab-bar", "angled-grab-bar", "folding-bar"]);
  assert.equal(colourLine(null), "Colour: to be chosen");
  assert.equal(colourLine("rose_gold"), "Colour: Rose Gold");
});

test("rounding: nearest k·₹1,000 − ₹1, halfway up, never below ₹999 (mason-api roundToNines)", () => {
  assert.equal(roundToNines(1_381_300, 100_000), 1_399_900); // 13,813 → 13,999
  assert.equal(roundToNines(3_031_650, 100_000), 2_999_900); // 30,316.50 → 29,999
  assert.equal(roundToNines(1_249_800, 100_000), 1_199_900); // 12,498 → 11,999 (just under halfway)
  assert.equal(roundToNines(1_249_900, 100_000), 1_299_900); // 12,499: exactly halfway between 11,999 and 12,999 → up
  assert.equal(roundToNines(10_000, 100_000), 99_900);
  assert.equal(roundToNines(1_299_900, 100_000), 1_299_900);
  assert.equal(roundToNines(123_456, 0), 123_456);
});

test("Accept needs a colour when the option includes a grab bar (Essential: essential tier + complimentary)", () => {
  const row = (component: string, tier: "essential" | "addon", complimentary = false) => ({ component, state: "recommended", tier, complimentary });
  assert.equal(optionHasGrabBar([row("short-vertical-grab-bar", "essential")], "essential"), true);
  assert.equal(optionHasGrabBar([row("folding-bar", "addon")], "essential"), false, "add-on only grab bar does not block Essential");
  assert.equal(optionHasGrabBar([row("folding-bar", "addon")], "essential_addon"), true);
  assert.equal(optionHasGrabBar([row("folding-bar", "addon", true)], "essential"), true, "complimentary counts in Essential");
  assert.equal(optionHasGrabBar([{ component: "angled-grab-bar", state: "declined", tier: "essential" }], "essential_addon"), false);
  assert.equal(optionHasGrabBar([row("two-way-lock", "essential")], "essential_addon"), false);
  assert.equal(codedMessage(new ApiError("x", 422, "COLOUR_REQUIRED")), COLOUR_REQUIRED_MESSAGE);
  assert.deepEqual(idempotencyHeaders("w-abcdefgh.v0", "colour"), { "Idempotency-Key": "w-abcdefgh.v0:colour" });
});

test("a draft kept on the tablet before the split is upgraded: Short/Long variants become items, a bare row both", () => {
  const legacy = (variant: string, qty = 1) => ({ component: "vertical-grab-bars", state: "recommended", qty, variant, tier: "addon" });
  const rest = initialItems().filter((item) => !item.component.includes("vertical"));
  const split = upgradeDraft({ ...draft(), items: [legacy("Short", 3), legacy("long"), ...rest] as unknown as BuilderDraft["items"], colour: undefined });
  assert.deepEqual(split.items.slice(0, 2).map((item) => [item.component, item.qty, item.tier, item.variant]), [["long-vertical-grab-bar", 1, "addon", ""], ["short-vertical-grab-bar", 3, "addon", ""]]);
  assert.equal(split.colour, null);
  const bare = upgradeDraft({ ...draft(), items: [legacy(""), ...rest] as unknown as BuilderDraft["items"] });
  assert.deepEqual(bare.items.slice(0, 2).map((item) => [item.component, item.qty]), [["long-vertical-grab-bar", 1], ["short-vertical-grab-bar", 2]]);
  assert.equal(draftBody({ ...draft(), items: [legacy("Short"), ...rest] as unknown as BuilderDraft["items"] }).items.length, 15);
  assert.equal(pricingKey(draft()), pricingKey(upgradeDraft(draft())));
});

test("offline pricing prices Long and Short as separate items and refuses the pre-split key", () => {
  const list = { version: "t", entries: [
    { component: "long-vertical-grab-bar", variant: null, unitPaise: 180_000 },
    { component: "short-vertical-grab-bar", variant: null, unitPaise: 150_000 }
  ] };
  const result = priceProposal([
    { component: "short-vertical-grab-bar", state: "recommended", qty: 2, tier: "essential" },
    { component: "long-vertical-grab-bar", state: "recommended", qty: 1, tier: "essential" }
  ], list, DEFAULT_PRICING_CONFIG);
  assert.deepEqual(result.snapshot.lines.map((line) => [line.component, line.canonical, line.name]), [
    ["short-vertical-grab-bar", "vertical-grab-bars", "Short vertical grab bar"], ["long-vertical-grab-bar", "vertical-grab-bars", "Long vertical grab bar"]]);
  assert.equal(result.essentialTotalPaise, 999_900); // 3,000 + 1,800 + 5,250 = 10,050 → nearest …999 is 9,999
  assert.throws(() => priceProposal([{ component: "vertical-grab-bars", state: "recommended", qty: 1, tier: "essential" }], list, DEFAULT_PRICING_CONFIG), /No price/);
});

test("queue: colour changes coalesce into one PATCH and sync after the proposal's save, in order", async () => {
  const store = memoryStore();
  const ref = "local:r1";
  await enqueue(store, { kind: "save", ref, draft: draft() });
  await enqueue(store, { kind: "colour", ref, colour: "gold" });
  await enqueue(store, { kind: "colour", ref, colour: "black" });
  assert.equal((await store.ops()).length, 2, "the second colour replaced the first");
  const calls: string[] = [];
  const executors: Executors = {
    async save(id) { calls.push(`save:${id ?? "new"}`); return { status: "done", id: "srv-1" }; },
    async colour(id, colour, key) { calls.push(`colour:${id}:${colour}:${key.endsWith(".v1") ? "v1" : key}`); return { status: "done" }; },
    async share() { return { status: "done" }; },
    async accept() { return { status: "done" }; },
    async lost() { return { status: "done" }; }
  };
  const outcome = await syncQueue(store, executors);
  assert.deepEqual(calls, ["save:new", "colour:srv-1:black:v1"]);
  assert.equal(outcome.remaining, 0);
});

test("a price list cached before the split still prices Long/Short (legacy vertical-grab-bars Short/Long rows)", () => {
  const list = { version: "old", entries: [
    { component: "vertical-grab-bars", variant: "Long", unitPaise: 150_000 },
    { component: "vertical-grab-bars", variant: " short ", unitPaise: 120_000 }
  ] };
  assert.deepEqual(findPriceEntry(list as never, "long-vertical-grab-bar"), { component: "long-vertical-grab-bar", variant: null, unitPaise: 150_000 });
  assert.equal(findPriceEntry(list as never, "short-vertical-grab-bar").unitPaise, 120_000);
  assert.throws(() => findPriceEntry({ version: "x", entries: [{ component: "vertical-grab-bars", variant: null, unitPaise: 1 }] } as never, "long-vertical-grab-bar"), /No price/);
});

test("collapsed colour changes keep the colour before the first queued change (restored on discard)", async () => {
  const store = memoryStore();
  await enqueue(store, { kind: "colour", ref: "p1", colour: "gold", previous: null });
  await enqueue(store, { kind: "colour", ref: "p1", colour: "black", previous: "gold" });
  const ops = await store.ops();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].kind === "colour" && ops[0].colour, "black");
  assert.equal(ops[0].kind === "colour" && ops[0].previous, null);
});

test("discarding a refused colour op restores the colour before it only when no later colour op is queued", async () => {
  const { colourAfterDiscard } = await import("./proposals/offline/queue");
  const refused = { kind: "colour" as const, ref: "p1", colour: "gold", previous: null };
  assert.equal(colourAfterDiscard(refused, []), null);
  assert.equal(colourAfterDiscard({ ...refused, previous: "black" }, [{ kind: "save", ref: "p2", draft: {} as never }]), "black");
  // A later colour op (Silver, queued after the refusal) still saves: keep the screen.
  assert.equal(colourAfterDiscard(refused, [{ kind: "colour", ref: "p1", colour: "silver", previous: "gold" }]), undefined);
  assert.equal(colourAfterDiscard({ kind: "share", ref: "p1" }, []), undefined);
  // A later save for the same proposal carries the draft's colour too: keep the screen.
  assert.equal(colourAfterDiscard(refused, [{ kind: "save", ref: "p1", draft: {} as never }]), undefined);
});

test("discarding a refused colour op hands its previous colour to the next colour op (never restores a colour the server never had)", async () => {
  const { colourHandOver } = await import("./proposals/offline/queue");
  const gold = { seq: 1, kind: "colour" as const, ref: "p1", colour: "gold", previous: null, queuedAt: 0, error: "refused" };
  const silver = { seq: 3, kind: "colour" as const, ref: "p1", colour: "silver", previous: "gold", queuedAt: 0 };
  const other = { seq: 2, kind: "colour" as const, ref: "p2", colour: "black", previous: null, queuedAt: 0 };
  assert.deepEqual(colourHandOver(gold as never, [gold, other, silver] as never), { ...silver, previous: null });
  assert.equal(colourHandOver(gold as never, [gold, other] as never), null);
  assert.equal(colourHandOver({ seq: 1, kind: "share", ref: "p1", queuedAt: 0 } as never, [silver] as never), null);
});
