"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { kv, offlineStore } from "../../../../../lib/proposals/offline/idb";
import { colourHandOver, enqueue as addOp, syncQueue, type Executors, type Op, type OpResult, type QueuedOp, type SyncEvent } from "../../../../../lib/proposals/offline/queue";
import { acceptProposal, markProposalLost, saveAndPriceProposal, setProposalColour, shareProposal } from "../actions";

/* Drives the offline queue from the staff screen: counts what is waiting, sends it when the connection returns
   (the browser's online event, a 20 s retry while anything waits, and on demand), and reports each op the API
   confirmed so the screen can pick up server ids, totals, the share link and the payments case. */

const RETRY_MS = 20_000;
const LOCK = "mason-proposals-sync";
const LEASE_KEY = "sync-lease";
const LEASE_MS = 60_000;
/** Attempts that threw while the browser reports online before staff are asked to reload (an out-of-date page
    after a deploy calls server actions that no longer exist). */
const STALE_AFTER = 3;
const TAB = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());

const fromResult = (result: { ok: boolean; error?: string; retryable?: boolean; id?: string | null; createRefused?: boolean }, data: unknown, id?: string | null): OpResult =>
  result.ok ? { status: "done", id: id ?? undefined, data }
    : result.retryable ? { status: "offline", id }
    : { status: "failed", error: result.error ?? "Refused by the server.", id, ...(result.createRefused ? { createRefused: true } : {}) };

const executors: Executors = {
  async save(serverId, draft, key, create) {
    if (!navigator.onLine) return { status: "offline" };
    const result = await saveAndPriceProposal(serverId, draft, key, create);
    const outcome = fromResult(result, result, result.id);
    return outcome.status === "done" && result.ok ? { ...outcome, totals: { essentialPaise: result.essentialPaise, addonPaise: result.addonPaise } } : outcome;
  },
  async colour(serverId, colour, key) {
    if (!navigator.onLine) return { status: "offline" };
    const result = await setProposalColour(serverId, colour, key);
    return fromResult(result, result);
  },
  async share(serverId, key) {
    if (!navigator.onLine) return { status: "offline" };
    const result = await shareProposal(serverId, key);
    if (result.ok && !result.shareUrl) return { status: "failed", error: "The proposal was not shared." };
    return fromResult(result, result);
  },
  async accept(serverId, option, key) {
    if (!navigator.onLine) return { status: "offline" };
    const result = await acceptProposal(serverId, option, key);
    return fromResult(result, result);
  },
  async lost(serverId, reason, note, key) {
    if (!navigator.onLine) return { status: "offline" };
    const result = await markProposalLost(serverId, reason, note, key);
    return fromResult(result, result);
  }
};

export type QueueState = { count: number; refs: string[]; failedRefs: string[]; syncing: boolean; failed: string | null; stale: boolean };

/** Browsers without Web Locks (Safari before 15.4): a lease in IndexedDB so two tabs do not sync at once. */
async function withLease(run: () => Promise<void>) {
  const now = Date.now();
  const lease = await kv.get<{ tab: string; until: number }>(LEASE_KEY).catch(() => undefined);
  if (lease && lease.tab !== TAB && lease.until > now) return;
  await kv.set(LEASE_KEY, { tab: TAB, until: now + LEASE_MS }).catch(() => undefined);
  const check = await kv.get<{ tab: string }>(LEASE_KEY).catch(() => undefined);
  if (check && check.tab !== TAB) return;
  try {
    await run();
  } finally {
    const held = await kv.get<{ tab: string }>(LEASE_KEY).catch(() => undefined);
    if (held?.tab === TAB) await kv.delete(LEASE_KEY).catch(() => undefined);
  }
}

export function useOfflineQueue(onDone: (event: SyncEvent) => void) {
  const [state, setState] = useState<QueueState>({ count: 0, refs: [], failedRefs: [], syncing: false, failed: null, stale: false });
  const running = useRef(false);
  const strikes = useRef(0);
  const done = useRef(onDone);
  done.current = onDone;

  const refresh = useCallback(async () => {
    const ops = await (await offlineStore()).ops();
    const failed = ops.find((op) => op.error)?.error ?? null;
    setState((current) => ({ ...current, count: ops.length, refs: [...new Set(ops.map((op) => op.ref))], failedRefs: ops.filter((op) => op.error).map((op) => op.ref), failed }));
    return ops.length;
  }, []);

  const runOnce = useCallback(async (retryFailed: boolean) => {
    const store = await offlineStore();
    if ((await store.ops()).length === 0) return;
    setState((current) => ({ ...current, syncing: true }));
    try {
      const outcome = await syncQueue(store, executors, { retryFailed, onDone: (event) => done.current(event) });
      strikes.current = outcome.state === "offline" && outcome.thrown && navigator.onLine ? strikes.current + 1 : outcome.done > 0 || outcome.state !== "offline" ? 0 : strikes.current;
      setState((current) => ({ ...current, stale: strikes.current >= STALE_AFTER }));
    } finally {
      setState((current) => ({ ...current, syncing: false }));
      await refresh();
    }
  }, [refresh]);

  /** Sends what is queued. One sync per device at a time: other tabs skip while one runs. */
  const sync = useCallback(async (retryFailed = false) => {
    if (running.current || typeof navigator === "undefined" || !navigator.onLine) return;
    running.current = true;
    try {
      if (navigator.locks?.request) await navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => (lock ? runOnce(retryFailed) : undefined));
      else await withLease(() => runOnce(retryFailed));
    } catch {
      // A failed sync leaves everything queued; the next attempt retries.
    } finally {
      running.current = false;
    }
  }, [runOnce]);

  /** `key`: reuse the Idempotency-Key base of an online attempt that did not finish (else a new one). */
  const enqueue = useCallback(async (op: Op, key?: string) => {
    await addOp(await offlineStore(), op, Date.now, key ? () => key : undefined);
    await refresh();
  }, [refresh]);

  /** Drops the op the server refused (staff chose to discard it) and returns it, so the screen can undo it.
      Discarding a share also drops that proposal's queued accept (the API accepts shared proposals only). */
  const discardFailed = useCallback(async (): Promise<{ op: QueuedOp; remaining: QueuedOp[] } | null> => {
    const store = await offlineStore();
    const ops = await store.ops();
    const failed = ops.find((op) => op.error) ?? null;
    if (!failed) {
      await refresh();
      return null;
    }
    const removed = new Set([failed.seq]);
    await store.remove(failed.seq);
    if (failed.kind === "share") {
      for (const op of ops) if (op.ref === failed.ref && op.kind === "accept" && op.seq > failed.seq) {
        await store.remove(op.seq);
        removed.add(op.seq);
      }
    }
    const handOver = colourHandOver(failed, ops);
    if (handOver) await store.put(handOver);
    await refresh();
    // What was still queued when this discard read the queue (a sync landing meanwhile cannot change the answer).
    return { op: failed, remaining: ops.filter((op) => !removed.has(op.seq)) };
  }, [refresh]);

  useEffect(() => {
    void refresh().then((count) => (count ? sync() : undefined));
    const online = () => void sync();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [refresh, sync]);

  useEffect(() => {
    // Keep retrying while any proposal still has work that is not held back by a refusal.
    const sendable = state.refs.some((ref) => !state.failedRefs.includes(ref));
    if (state.count === 0 || !sendable) return;
    const timer = window.setInterval(() => void sync(), RETRY_MS);
    return () => window.clearInterval(timer);
  }, [state.count, state.refs, state.failedRefs, sync]);

  return { ...state, enqueue, sync, discardFailed, refresh };
}
