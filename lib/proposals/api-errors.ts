import { ApiError } from "../api";

/* How the staff Proposal Builder reads mason-api's proposal errors (`{error, code}`; mason-api docs/proposals.md,
   "Go-live fixes"). Shared by the server actions and the offline queue, so a refusal reads the same online and
   after a sync. */

/** Agent Accept that needs an admin: an overridden price, a lead or case not assigned to this agent, or an
    earlier admin decision or payment on the case. */
export const ASK_ADMIN = "Ask Tarang or Pranay to approve.";
export const COLLECTION_GUARD = "An earlier proposal has a payment; ask an admin.";
/** 422 COLOUR_REQUIRED (mason-api #58): the chosen option includes a grab bar and the proposal has no colour. */
export const COLOUR_REQUIRED_MESSAGE = "Choose the grab-bar colour before accepting this option.";

const ASK_ADMIN_CODES = new Set([
  "ADMIN_REQUIRED_OVERRIDE",
  "NOT_ASSIGNED",
  "CASE_NOT_ASSIGNED_TO_AGENT",
  "ADMIN_REQUIRED_EARLIER_DECISION",
  // Not in the CTO's list, but the same situation: the case has live Payment Links, so only an admin may accept.
  "ADMIN_REQUIRED_LIVE_LINKS"
]);

/** The API's code, when the error came from mason-api. */
export const errorCode = (error: unknown): string | undefined => (error instanceof ApiError ? error.code : undefined);

/** Retry later, keeping the item queued: the request with this Idempotency-Key is still running (409) or its
    outcome was not recorded yet (503). Neither is a refusal. */
export function isRetryLater(error: unknown): boolean {
  const code = errorCode(error);
  return code === "IDEMPOTENCY_IN_PROGRESS" || code === "IDEMPOTENCY_OUTCOME_UNKNOWN";
}

/** 5xx answers that are configuration, not a passing problem: shown at once, never queued to retry forever. */
const PERMANENT_CODES = new Set(["SHARE_LINKS_NOT_CONFIGURED", "PDF_STORAGE_NOT_CONFIGURED", "PAYMENTS_SCHEMA_NOT_READY"]);

/** A passing problem (no connection, server error, rate limit, idempotent request still running): queued work
    waits and tries again with the same key. */
export function isRetryable(error: unknown): boolean {
  // fetch() itself failed (the API could not be reached): a TypeError, often with a network `cause`. Anything
  // else that is not an ApiError is a bug and is reported, not retried forever.
  if (error instanceof TypeError) return true;
  if (PERMANENT_CODES.has(errorCode(error) ?? "")) return false;
  return error instanceof ApiError && (error.status >= 500 || error.status === 429 || isRetryLater(error));
}

/** Copy for a proposal error, or null when the code has no special wording (callers fall back to the API's
    own message). */
export function codedMessage(error: unknown): string | null {
  const code = errorCode(error);
  if (!code) return null;
  if (ASK_ADMIN_CODES.has(code)) return ASK_ADMIN;
  if (code === "COLLECTION_ON_EARLIER_PROPOSAL") return COLLECTION_GUARD;
  if (code === "COLOUR_REQUIRED") return COLOUR_REQUIRED_MESSAGE;
  if (isRetryLater(error)) return "The server is still finishing this request. It will be tried again shortly.";
  if (code === "IDEMPOTENCY_KEY_REUSED") return "This change clashed with an earlier one. Reload the proposal and try again.";
  if (code === "PRICE_LIST_UNAVAILABLE") return "The price list is unavailable. Totals will appear once it loads.";
  return null;
}

/* Idempotency-Key (gap 10): one key per queued item, reused on every retry of it. A queued save that takes a
   newer draft is a different request, so its version is part of the key; each API route gets its own suffix
   (the API refuses one key on two routes). 8–128 of A-Z a-z 0-9 _ . : - */

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

export type IdempotentStep = "create" | "save" | "colour" | "share" | "accept" | "lost";

/** The header for one step of an item, or none when the base key is missing or malformed. */
export function idempotencyHeaders(base: string | null | undefined, step: IdempotentStep): Record<string, string> {
  if (!base) return {};
  const key = `${base}:${step}`;
  return KEY_PATTERN.test(key) ? { "Idempotency-Key": key } : {};
}

/** A fresh item key for one user action online. Send it with `onlineItemKey` and, if the action falls back to
    the queue, enqueue it as the item's key: the queued retries then send exactly the same Idempotency-Key. */
export function newItemKey(random: () => string = () => crypto.randomUUID()): string {
  return `w-${random()}`;
}

/** The header base for an online action: the same as the queued item would use (version 0). */
export const onlineItemKey = (item: string): string => queuedItemKey({ key: item, seq: 0, queuedAt: 0, version: 0 });

/** The base key of a queued op: its own key plus the draft version it carries. */
export function queuedItemKey(op: { key?: string; seq: number; queuedAt: number; version?: number }): string {
  return `${op.key ?? `q-${op.queuedAt}-${op.seq}`}.v${op.version ?? 0}`;
}
