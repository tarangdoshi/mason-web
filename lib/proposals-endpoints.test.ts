import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ApiError } from "./api";
import { ASK_ADMIN, codedMessage, COLLECTION_GUARD, idempotencyHeaders, isRetryable, isRetryLater, onlineItemKey, queuedItemKey } from "./proposals/api-errors";
import { withCachedPriceList, type CachedPriceList, type OfflineBundle } from "./proposals/offline/bundle";
import { enqueue, memoryStore, newLocalRef, syncQueue, type CreateAttempt, type Executors } from "./proposals/offline/queue";
import { cleanEtag, fetchStaffPriceList } from "./proposals/price-list";
import { initialItems, type BuilderDraft } from "./proposals/builder";

/* Go-live item 4: the web on mason-api #56's real endpoints (staff price list with ETag/304, Lost, Idempotency-Key)
   and its error codes. Synthetic values only. */

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const api = (status: number, code?: string) => new ApiError("x", status, code);

test("error codes: agent-needs-admin codes ask Tarang or Pranay; the collection guard asks an admin", () => {
  for (const code of ["ADMIN_REQUIRED_OVERRIDE", "NOT_ASSIGNED", "CASE_NOT_ASSIGNED_TO_AGENT", "ADMIN_REQUIRED_EARLIER_DECISION", "ADMIN_REQUIRED_LIVE_LINKS"]) {
    assert.equal(codedMessage(api(403, code)), ASK_ADMIN, code);
    assert.equal(isRetryable(api(403, code)), false, code);
  }
  assert.equal(ASK_ADMIN, "Ask Tarang or Pranay to approve.");
  assert.equal(codedMessage(api(409, "COLLECTION_ON_EARLIER_PROPOSAL")), COLLECTION_GUARD);
  assert.equal(COLLECTION_GUARD, "An earlier proposal has a payment; ask an admin.");
  assert.equal(isRetryable(api(409, "COLLECTION_ON_EARLIER_PROPOSAL")), false);
  assert.equal(codedMessage(api(409, "PROPOSAL_SUPERSEDED")), null, "the API's own wording");
  assert.equal(codedMessage(new Error("x")), null);
});

test("409 IDEMPOTENCY_IN_PROGRESS and 503 IDEMPOTENCY_OUTCOME_UNKNOWN mean retry later; other 409s do not", () => {
  assert.equal(isRetryLater(api(409, "IDEMPOTENCY_IN_PROGRESS")), true);
  assert.equal(isRetryLater(api(503, "IDEMPOTENCY_OUTCOME_UNKNOWN")), true);
  assert.equal(isRetryable(api(409, "IDEMPOTENCY_IN_PROGRESS")), true);
  assert.equal(isRetryable(api(503, "IDEMPOTENCY_OUTCOME_UNKNOWN")), true);
  assert.equal(isRetryable(api(409, "ALREADY_LOST")), false);
  assert.equal(isRetryable(api(422, "IDEMPOTENCY_KEY_REUSED")), false);
  assert.equal(isRetryable(api(429)), true);
  assert.equal(isRetryable(new TypeError("fetch failed")), true);
});

test("Idempotency-Key: per item and step, valid for the API, none without a base", () => {
  assert.deepEqual(idempotencyHeaders("w-1234abcd", "create"), { "Idempotency-Key": "w-1234abcd:create" });
  assert.deepEqual(idempotencyHeaders(null, "share"), {});
  assert.deepEqual(idempotencyHeaders("bad key!", "lost"), {}, "a malformed key is never sent (the API would 400)");
  assert.equal(queuedItemKey({ key: "w-abc", seq: 3, queuedAt: 1, version: 2 }), "w-abc.v2");
  assert.equal(queuedItemKey({ seq: 3, queuedAt: 1700000000000 }), "q-1700000000000-3.v0", "older items still get a stable key");
  for (const step of ["create", "save", "share", "accept", "lost"] as const) {
    assert.match(idempotencyHeaders(queuedItemKey({ key: `w-${crypto.randomUUID()}`, seq: 1, queuedAt: 1, version: 999 }), step)["Idempotency-Key"], /^[A-Za-z0-9_.:-]{8,128}$/);
  }
});

const draft = (name: string): BuilderDraft => ({ zohoLeadId: "123456789", displayName: name, proposalDate: "2026-11-30", rooms: 1, items: initialItems() });

test("queue: one key per item, the same on every retry; a merged newer draft is a new request", async () => {
  const store = memoryStore();
  const ref = newLocalRef(() => "r1");
  let n = 0;
  await enqueue(store, { kind: "save", ref, draft: draft("A") }, Date.now, () => `w-item${++n}`);
  await enqueue(store, { kind: "save", ref, draft: draft("B") }, Date.now, () => `w-item${++n}`);
  const keys: string[] = [];
  let calls = 0;
  const executors: Executors = {
    async save(_id, _draft, key) {
      keys.push(key);
      calls += 1;
      return calls < 3 ? { status: "offline" } : { status: "done", id: "srv-1" };
    },
    async colour(_id, _c, key) { keys.push(key); return { status: "done" }; },
    async share(_id, key) { keys.push(key); return { status: "done" }; },
    async accept(_id, _o, key) { keys.push(key); return { status: "done" }; },
    async lost(_id, _r, _n, key) { keys.push(key); return { status: "done" }; }
  };
  await syncQueue(store, executors);
  await syncQueue(store, executors);
  await syncQueue(store, executors);
  assert.deepEqual(keys, ["w-item1.v1", "w-item1.v1", "w-item1.v1"], "merged into one item (version 1), key reused on each retry");
  await enqueue(store, { kind: "share", ref }, Date.now, () => "w-share");
  await enqueue(store, { kind: "lost", ref, reason: "price", note: "" }, Date.now, () => "w-lost");
  await syncQueue(store, executors);
  assert.deepEqual(keys.slice(3), ["w-share.v0", "w-lost.v0"]);
});

test("queue: a create whose answer was lost is replayed exactly (same key, first draft) even after newer edits", async () => {
  const store = memoryStore();
  const ref = newLocalRef(() => "r2");
  await enqueue(store, { kind: "save", ref, draft: draft("First") }, Date.now, () => "w-create1");
  const seen: { id: string | null; draft: string; key: string; create: CreateAttempt | null | undefined }[] = [];
  let attempt = 0;
  const executors = {
    async save(id: string | null, d: BuilderDraft, key: string, create?: CreateAttempt | null) {
      seen.push({ id, draft: d.displayName, key, create });
      attempt += 1;
      if (attempt === 1) throw new TypeError("fetch failed"); // reached the server? unknown
      return { status: "done" as const, id: "srv-2" };
    }
  } as unknown as Executors;
  await syncQueue(store, executors);
  await enqueue(store, { kind: "save", ref, draft: draft("Second") }); // staff kept editing offline
  await syncQueue(store, executors);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].key, "w-create1.v1", "the save itself is the newer request");
  assert.deepEqual(seen[1].create, seen[0].create, "the same create is resent");
  assert.equal(seen[1].create?.key, "w-create1.v0");
  assert.equal(seen[1].create?.draft.displayName, "First");
  assert.equal(seen[1].draft, "Second", "and the newer draft is saved over it");
  assert.equal(store.dump().ids[ref], "srv-2");
});

test("save action: replays the recorded create, then PATCHes the newer draft with its own key", () => {
  const actions = read("app/(crm)/crm/proposals/actions.ts");
  assert.match(actions, /headers: idempotencyHeaders\(first\?\.key \?\? key, "create"\)/);
  assert.match(actions, /method: "PATCH", token: auth\.token, body, headers: idempotencyHeaders\(key, "save"\)/);
  assert.match(actions, /\/share`, \{ method: "POST", token: auth\.token, headers: idempotencyHeaders\(key, "share"\) \}/);
  assert.match(actions, /body: \{ option \}, headers: idempotencyHeaders\(key, "accept"\)/);
  assert.match(actions, /headers: idempotencyHeaders\(key, "lost"\)/);
  assert.doesNotMatch(actions, /not available on the server yet/, "the Lost stub is gone");
  const queue = read("app/(crm)/crm/proposals/new/use-offline-queue.ts");
  assert.match(queue, /saveAndPriceProposal\(serverId, draft, key, create\)/);
  assert.match(queue, /shareProposal\(serverId, key\)/);
  assert.match(queue, /acceptProposal\(serverId, option, key\)/);
  assert.match(queue, /markProposalLost\(serverId, reason, note, key\)/);
});

const LIST = { version: "pl-1", entries: [{ component: "grab_bar", variant: null, unitPaise: 100 }] };
const CONFIG = { manpower: { kind: "fixed" as const, amountPaise: 525000 }, roundUpStepPaise: 100000 };

function fakeFetch(respond: (headers: Headers) => Response) {
  const calls: Headers[] = [];
  const impl = (async (_url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push(headers);
    return respond(headers);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

test("price list: 200 is fresh with its ETag; If-None-Match is forwarded and 304 means unchanged", async () => {
  const fresh = fakeFetch(() => new Response(JSON.stringify({ data: { ...LIST, config: CONFIG } }), { status: 200, headers: { etag: '"pl-abc"' } }));
  const got = await fetchStaffPriceList("tok", null, fresh.impl);
  assert.deepEqual(got, { status: "fresh", priceList: LIST, pricing: CONFIG, etag: '"pl-abc"' });
  assert.equal(fresh.calls[0].get("if-none-match"), null);
  assert.equal(fresh.calls[0].get("authorization"), "Bearer tok");

  const same = fakeFetch((headers) => new Response(null, { status: headers.get("if-none-match") === '"pl-abc"' ? 304 : 200, headers: { etag: '"pl-abc"' } }));
  assert.deepEqual(await fetchStaffPriceList("tok", '"pl-abc"', same.impl), { status: "unchanged", etag: '"pl-abc"' });

  assert.deepEqual(await fetchStaffPriceList("tok", null, fakeFetch(() => new Response("{}", { status: 503 })).impl), { status: "unavailable" });
  assert.deepEqual(await fetchStaffPriceList("tok", null, fakeFetch(() => new Response("{}", { status: 401 })).impl), { status: "unauthorized" });
  assert.deepEqual(await fetchStaffPriceList("tok", null, fakeFetch(() => { throw new TypeError("down"); }).impl), { status: "unavailable" });
  const bad = fakeFetch(() => new Response(JSON.stringify({ data: { version: "x", entries: [{ component: "a", variant: null, unitPaise: -1 }], config: CONFIG } }), { status: 200 }));
  assert.deepEqual(await fetchStaffPriceList("tok", null, bad.impl), { status: "unavailable" }, "an invalid list is never used");
  assert.equal(cleanEtag('W/"pl-abc"'), 'W/"pl-abc"');
  assert.equal(cleanEtag('"a"\r\nx: y'), null, "no header injection");
  assert.equal(cleanEtag("x".repeat(300)), null);
});

const bundle = (patch: Partial<OfflineBundle> = {}): OfflineBundle => ({ staff: { id: "s1", role: "AGENT" }, content: null, priceList: null, pricing: null, fetchedAt: "2026-11-30T00:00:00Z", ...patch });
const cached: CachedPriceList = { etag: '"pl-abc"', priceList: LIST, pricing: CONFIG, staffId: "s1" };

test("tablet copy: a fresh list is kept; unchanged or unavailable falls back to it; never another staff member's", () => {
  const fresh = withCachedPriceList(bundle({ priceList: LIST, pricing: CONFIG, priceListStatus: "fresh", priceListEtag: '"pl-new"' }), cached);
  assert.deepEqual(fresh.save, { ...cached, etag: '"pl-new"' });
  const unchanged = withCachedPriceList(bundle({ priceListStatus: "unchanged", priceListEtag: '"pl-abc"' }), cached);
  assert.deepEqual(unchanged.bundle.priceList, LIST);
  assert.equal(unchanged.save, null);
  assert.deepEqual(withCachedPriceList(bundle({ priceListStatus: "unavailable" }), cached).bundle.pricing, CONFIG);
  assert.equal(withCachedPriceList(bundle({ priceListStatus: "unchanged" }), { ...cached, staffId: "s2" }).bundle.priceList, null);
  assert.equal(withCachedPriceList(bundle(), null).bundle.priceList, null);
});

test("bundle route and builder: ETag sent and forwarded; the stub comment is gone", () => {
  const route = read("app/(crm)/crm/proposals/offline-bundle/route.ts");
  assert.match(route, /fetchStaffPriceList\(token, request\.headers\.get\(PRICE_LIST_ETAG_HEADER\)\)/);
  assert.doesNotMatch(route, /Proposed mason-api endpoint/);
  const builder = read("app/(crm)/crm/proposals/new/proposal-builder.tsx");
  assert.match(builder, /headers: etag \? \{ \[PRICE_LIST_ETAG_HEADER\]: etag \} : \{\}/);
  assert.match(builder, /withCachedPriceList\(raw, cached\)/);
  assert.match(builder, /setBundle\(withCachedPriceList\(value, cached\)\.bundle\)/, "the offline copy is merged too");
});

test("api client keeps the API's error code", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Ask", code: "NOT_ASSIGNED" }), { status: 403 })) as typeof fetch;
  try {
    const { apiFetch } = await import("./api");
    await assert.rejects(apiFetch("/x"), (error: unknown) => error instanceof ApiError && error.code === "NOT_ASSIGNED" && error.status === 403);
  } finally {
    globalThis.fetch = original;
  }
});

test("review 1/5: an online action that falls back to the queue sends exactly the same Idempotency-Key", async () => {
  const item = "w-11111111-2222-4333-8444-555555555555";
  const store = memoryStore();
  const ref = newLocalRef(() => "r9");
  await store.setServerId(ref, "srv-9");
  for (const op of [{ kind: "share", ref }, { kind: "accept", ref, option: "essential" }, { kind: "lost", ref, reason: "price", note: "" }] as const) {
    await enqueue(store, op, Date.now, () => item);
  }
  const queued = (await store.ops()).map((op) => queuedItemKey(op));
  assert.deepEqual(queued, [onlineItemKey(item), onlineItemKey(item), onlineItemKey(item)]);
  for (const step of ["share", "accept", "lost"] as const) assert.deepEqual(idempotencyHeaders(onlineItemKey(item), step), idempotencyHeaders(queued[0], step));
  const builder = read("app/(crm)/crm/proposals/new/proposal-builder.tsx");
  assert.match(builder, /acceptProposal\(idRef\.current, option, onlineItemKey\(acceptKey\)\)/);
  assert.match(builder, /enqueue\(\{ kind: "accept", ref: proposalRef, option \}, acceptKey\)/);
  assert.match(builder, /markProposalLost\(idRef\.current, reason, note, onlineItemKey\(lostKey\)\)/);
  assert.match(builder, /enqueue\(\{ kind: "lost", ref: proposalRef, reason, note \}, lostKey\)/);
  assert.match(builder, /enqueue\(\{ kind: "share", ref: proposalRef \}, shareKey\)/);
  const share = read("app/(crm)/crm/proposals/new/customer-actions.tsx");
  assert.match(share, /shareProposal\(proposalId, onlineItemKey\(shareKey\)\)/);
  assert.equal((share.match(/return queueShare\(shareKey\);/g) ?? []).length, 2);
});

test("review 2: a refused create releases its recorded attempt, so the corrected draft is created next", async () => {
  const store = memoryStore();
  const ref = newLocalRef(() => "r10");
  await enqueue(store, { kind: "save", ref, draft: draft("Bad") }, Date.now, () => "w-bad");
  const executors = { async save() { return { status: "failed" as const, error: "Invalid proposal input.", createRefused: true }; } } as unknown as Executors;
  await syncQueue(store, executors);
  assert.equal(await store.createAttempt(ref), null);
});

test("re-review: a failure before the create is sent (session ended) keeps the attempt, so no second proposal", async () => {
  const store = memoryStore();
  const ref = newLocalRef(() => "r11");
  await enqueue(store, { kind: "save", ref, draft: draft("First") }, Date.now, () => "w-first");
  const keys: (string | undefined)[] = [];
  let call = 0;
  const executors = {
    async save(_id: string | null, _d: BuilderDraft, _k: string, create?: CreateAttempt | null) {
      keys.push(create?.key);
      call += 1;
      if (call === 1) return { status: "offline" as const }; // answer lost: outcome unknown
      if (call === 2) return { status: "failed" as const, error: "Your session has ended. Sign in again." }; // nothing sent
      return { status: "done" as const, id: "srv-11" };
    }
  } as unknown as Executors;
  await syncQueue(store, executors);
  await syncQueue(store, executors);
  await enqueue(store, { kind: "save", ref, draft: draft("Second") }); // edited meanwhile
  await syncQueue(store, executors, { retryFailed: true });
  assert.deepEqual(keys, ["w-first.v0", "w-first.v0", "w-first.v0"], "the same create every time");
  const actions = read("app/(crm)/crm/proposals/actions.ts");
  assert.match(actions, /const createRefused = creating && error instanceof ApiError && !retryable\(error\)\n\s+&& !\[401, 403, 404\]\.includes\(error\.status\) && error\.code !== "IDEMPOTENCY_KEY_REUSED";/);
  const builder = read("app/(crm)/crm/proposals/new/proposal-builder.tsx");
  assert.match(builder, /if \(result\.id \|\| \(!result\.ok && result\.createRefused\)\) pendingCreate\.current = null;/);
});

test("review 3: the Zoho Lead ID stays fixed while a create's outcome is unknown", () => {
  const builder = read("app/(crm)/crm/proposals/new/proposal-builder.tsx");
  assert.match(builder, /readOnly=\{ref !== null \|\| pendingLead !== null\}/);
  assert.match(builder, /setPendingLead\(pendingCreate\.current\?\.draft\.zohoLeadId \?\? null\)/);
});

test("review 4: configuration 503s are shown, not queued forever", () => {
  for (const code of ["SHARE_LINKS_NOT_CONFIGURED", "PDF_STORAGE_NOT_CONFIGURED", "PAYMENTS_SCHEMA_NOT_READY"]) assert.equal(isRetryable(api(503, code)), false, code);
  assert.equal(isRetryable(api(503, "PRICE_LIST_UNAVAILABLE")), true);
  assert.equal(isRetryable(api(503)), true);
});
