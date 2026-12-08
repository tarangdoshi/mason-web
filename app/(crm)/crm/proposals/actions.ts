"use server";

import { apiFetch, ApiError } from "../../../../lib/api";
import { getCrmSessionToken, getCurrentStaffUser } from "../../../../lib/crm";
import { proposalsEnabled } from "../../../../lib/proposals/flag";
import { draftBody, draftProblem, overridePayload, type BuilderDraft, type OverrideInput } from "../../../../lib/proposals/builder";
import { loadProposalContent } from "../../../../lib/proposals/content";
import { lostProblem } from "../../../../lib/proposals/lost";
import { isGrabBarColour } from "../../../../lib/proposals/components";
import { ASK_ADMIN, codedMessage, idempotencyHeaders, isRetryable } from "../../../../lib/proposals/api-errors";
import { buildProposalDoc, viewFromStaffProposal, type ProposalDoc, type StaffProposal } from "../../../../lib/proposals/document";

/* Server actions for the staff Proposal Builder. They return results instead of redirecting,
   so the tablet screen can show live totals without a page reload. The API is the authority on
   access (AGENT sees only their own proposals; override is ADMIN-only) — these checks only avoid
   pointless calls. */

type ProposalRecord = {
  id: string;
  essentialTotalPaise: number | null;
  addonTotalPaise: number | null;
  priceListVersion: string | null;
  override: { essentialPaise?: number; addonPaise?: number; reason: string } | null;
  proposalDate?: string | null; // present once the api lane adds the field
};

export type PriceResult =
  | { ok: true; id: string; essentialPaise: number | null; addonPaise: number | null; priceListVersion: string | null; dateSaved: boolean }
  /** `createRefused`: the API itself refused the create (its key is released), so the next create may use a new
      key. Never set when nothing was sent (session ended, flag off) or the outcome is unknown. */
  | { ok: false; id: string | null; error: string; retryable?: boolean; createRefused?: boolean };

export type OverrideResult =
  | { ok: true; essentialPaise: number | null; addonPaise: number | null; reason: string }
  | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function session() {
  if (!proposalsEnabled()) return { error: "Proposals are not enabled." } as const;
  const user = await getCurrentStaffUser();
  const token = await getCrmSessionToken();
  if (!user || !token) return { error: "Your session has ended. Sign in again." } as const;
  return { user, token } as const;
}

/** A passing problem (server error, price list briefly unavailable, the same Idempotency-Key still running):
    queued work waits and tries again with the same key. */
const retryable = isRetryable;

function message(error: unknown): string {
  const coded = codedMessage(error);
  if (coded) return coded;
  if (error instanceof ApiError) {
    // The API's own 404 (e.g. "Proposal not found.") is shown as-is; a bare 404 means the routes are off.
    if (error.status === 404) return error.message && error.message !== "Request failed." && error.message !== "Not Found" ? error.message : "The proposal service is not available yet.";
    if (error.status === 503) return "The price list is unavailable. Totals will appear once it loads.";
    return error.message;
  }
  return "The proposal could not be priced. Try again.";
}

/** Creates the draft on first call, otherwise updates it, then prices it with the current price list.
    `key`: the item's Idempotency-Key base (the queue's per-item key, or one per user action online), so a retry
    after a lost response replays the create instead of making a second proposal. */
export async function saveAndPriceProposal(id: string | null, draft: BuilderDraft, key?: string | null, create?: { key: string; draft: BuilderDraft } | null): Promise<PriceResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, id, error: auth.error ?? "Unavailable." };
  const problem = draftProblem(draft);
  if (problem) return { ok: false, id, error: problem };
  if (id !== null && !UUID.test(id)) return { ok: false, id: null, error: "Unknown proposal." };

  const body = draftBody(draft);
  // A create already attempted for this proposal (queued work) is resent exactly, so the API replays it.
  const first = create && !draftProblem(create.draft) ? create : null;
  let proposalId = id;
  let creating = false;
  try {
    if (proposalId === null) {
      creating = true;
      const createDraft = first?.draft ?? draft;
      const created = await apiFetch<{ data: ProposalRecord }>("/api/v1/internal/proposals", {
        method: "POST", token: auth.token, body: { zohoLeadId: createDraft.zohoLeadId.trim(), ...draftBody(createDraft) },
        headers: idempotencyHeaders(first?.key ?? key, "create")
      });
      proposalId = created.data.id;
      creating = false;
      if (first && JSON.stringify(draftBody(first.draft)) !== JSON.stringify(body)) {
        await apiFetch(`/api/v1/internal/proposals/${proposalId}`, { method: "PATCH", token: auth.token, body, headers: idempotencyHeaders(key, "save") });
      }
    } else {
      await apiFetch(`/api/v1/internal/proposals/${proposalId}`, { method: "PATCH", token: auth.token, body, headers: idempotencyHeaders(key, "save") });
    }
    const priced = await apiFetch<{ data: { proposal: ProposalRecord } }>(`/api/v1/internal/proposals/${proposalId}/price`, {
      method: "POST", token: auth.token
    });
    const proposal = priced.data.proposal;
    return {
      ok: true, id: proposal.id, essentialPaise: proposal.essentialTotalPaise, addonPaise: proposal.addonTotalPaise,
      priceListVersion: proposal.priceListVersion, dateSaved: proposal.proposalDate !== undefined && proposal.proposalDate === body.proposalDate
    };
  } catch (error) {
    // Only a refusal of the create itself: auth (401/403), routes off (404) and a reused key (a create with this key
    // already exists) prove nothing about an earlier create, so its attempt is kept and replayed.
    const createRefused = creating && error instanceof ApiError && !retryable(error)
      && ![401, 403, 404].includes(error.status) && error.code !== "IDEMPOTENCY_KEY_REUSED";
    return { ok: false, id: proposalId, error: message(error), retryable: retryable(error), ...(createRefused ? { createRefused: true } : {}) };
  }
}

export async function overrideProposal(id: string, input: OverrideInput, hasAddon: boolean): Promise<OverrideResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, error: auth.error ?? "Unavailable." };
  if (auth.user.role !== "ADMIN") return { ok: false, error: "Only an admin can override a proposal price." };
  if (!UUID.test(id)) return { ok: false, error: "Price the proposal before overriding it." };
  const parsed = overridePayload(input, hasAddon);
  if (!parsed.ok) return parsed;
  try {
    const response = await apiFetch<{ data: ProposalRecord }>(`/api/v1/internal/proposals/${id}/override`, {
      method: "POST", token: auth.token, body: parsed.payload
    });
    const override = response.data.override;
    return {
      ok: true,
      essentialPaise: override?.essentialPaise ?? response.data.essentialTotalPaise,
      addonPaise: response.data.addonTotalPaise === null ? null : (override?.addonPaise ?? response.data.addonTotalPaise),
      reason: parsed.payload.reason
    };
  } catch (error) {
    return { ok: false, error: error instanceof ApiError ? error.message : "The override could not be saved." };
  }
}

/** mason-api's Zoho Note outcome on share ("pending": another request is adding it right now). */
export type ZohoNote = "added" | "failed" | "skipped" | "unchanged" | "pending";
const ZOHO_NOTES = new Set<string>(["added", "failed", "skipped", "unchanged", "pending"]);

export type DocumentResult =
  | { ok: true; doc: ProposalDoc; shareToken: string | null; shareUrl: string | null; zohoNote?: ZohoNote | null }
  | { ok: false; error: string; retryable?: boolean };

/** Customer links always use the public site, never the host the CRM happens to be open on (preview, vercel.app). */
function shareOrigin(): string {
  return (process.env.PROPOSALS_SHARE_ORIGIN || "https://www.masoncompany.in").replace(/\/$/, "");
}

/** The customer document for a priced proposal, with DRAFT Sanity copy over published (staff preview).
    The share token is returned only once the proposal is shared. */
async function proposalDocument(token: string, id: string): Promise<DocumentResult> {
  const response = await apiFetch<{ data: StaffProposal & { shareToken?: string } }>(`/api/v1/internal/proposals/${id}`, { token });
  const proposal = response.data;
  if (proposal.essentialTotalPaise === null) return { ok: false, error: "Price the proposal first." };
  const content = await loadProposalContent({ preview: true });
  if (!content) return { ok: false, error: "The proposal template is not set up in the CMS yet." };
  const doc = buildProposalDoc(viewFromStaffProposal(proposal), content);
  const shared = proposal.status.toUpperCase() !== "DRAFT";
  const shareToken = shared && proposal.shareToken ? proposal.shareToken : null;
  return { ok: true, doc, shareToken, shareUrl: shareToken ? `${shareOrigin()}/p/${shareToken}` : null };
}

/** "Show family": the proposal exactly as the customer will see it. */
export async function loadProposalDocument(id: string): Promise<DocumentResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, error: auth.error ?? "Unavailable." };
  if (!UUID.test(id)) return { ok: false, error: "Price the proposal first." };
  try {
    return await proposalDocument(auth.token, id);
  } catch (error) {
    return { ok: false, error: error instanceof ApiError ? message(error) : "The proposal could not be loaded." };
  }
}

/** Shares the proposal (DRAFT → SHARED; the API records the SHARED event and locks the draft), then returns
    the document and share token for the PDF and link. Repeating it on a shared proposal is harmless. */
export async function shareProposal(id: string, key?: string | null): Promise<DocumentResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, error: auth.error ?? "Unavailable." };
  if (!UUID.test(id)) return { ok: false, error: "Price the proposal first." };
  try {
    const shared = await apiFetch<{ data?: { zohoNote?: string } }>(`/api/v1/internal/proposals/${id}/share`, { method: "POST", token: auth.token, headers: idempotencyHeaders(key, "share") });
    const note = shared?.data?.zohoNote;
    const result = await proposalDocument(auth.token, id);
    if (result.ok && !result.shareToken) return { ok: false, error: "The proposal was not shared. Try again." };
    return result.ok ? { ...result, zohoNote: note && ZOHO_NOTES.has(note) ? (note as ZohoNote) : null } : result;
  } catch (error) {
    return { ok: false, error: error instanceof ApiError ? message(error) : "The proposal could not be shared.", retryable: retryable(error) };
  }
}

export type AcceptResult =
  | { ok: true; commercialCaseId: string; option: "essential" | "essential_addon" }
  | { ok: false; error: string; retryable?: boolean };

/** "Customer accepts": records the chosen option (mason-api Accept opens or finds the payments case and its
    revision). An admin always may; an agent only on a lead assigned to them at the computed price (the API
    decides; an overridden price is refused here first). The proposal must be shared first. */
export async function acceptProposal(id: string, option: "essential" | "essential_addon", key?: string | null): Promise<AcceptResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, error: auth.error ?? "Unavailable." };
  if (!UUID.test(id)) return { ok: false, error: "Save the proposal first." };
  if (option !== "essential" && option !== "essential_addon") return { ok: false, error: "Choose an option." };
  try {
    if (auth.user.role !== "ADMIN") {
      const current = await apiFetch<{ data: { override: ProposalRecord["override"] } }>(`/api/v1/internal/proposals/${id}`, { token: auth.token });
      if (current.data.override) return { ok: false, error: ASK_ADMIN };
    }
    const response = await apiFetch<{ data: { commercialCaseId: string } }>(`/api/v1/internal/proposals/${id}/accept`, {
      method: "POST", token: auth.token, body: { option }, headers: idempotencyHeaders(key, "accept")
    });
    return { ok: true, commercialCaseId: response.data.commercialCaseId, option };
  } catch (error) {
    return { ok: false, error: error instanceof ApiError ? message(error) : "The acceptance could not be recorded.", retryable: retryable(error) };
  }
}

export type ColourResult = { ok: true } | { ok: false; error: string; retryable?: boolean };

/** Saves only the grab-bar colour (PATCH `{colour}`; mason-api #58): allowed on a draft or a SHARED proposal, keeps the
    share link and never re-prices, so an admin override stays. null = "to be chosen". Fixed once accepted. */
export async function setProposalColour(id: string, colour: string | null, key?: string | null): Promise<ColourResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, error: auth.error ?? "Unavailable." };
  if (!UUID.test(id)) return { ok: false, error: "Save the proposal first." };
  if (colour !== null && !isGrabBarColour(colour)) return { ok: false, error: "Choose Black, Gold, Rose Gold or Silver." };
  try {
    await apiFetch(`/api/v1/internal/proposals/${id}`, { method: "PATCH", token: auth.token, body: { colour }, headers: idempotencyHeaders(key, "colour") });
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && error.code === "NOT_DRAFT") return { ok: false, error: "The colour can no longer be changed: this proposal was accepted or closed." };
    return { ok: false, error: error instanceof ApiError ? message(error) : "The colour could not be saved.", retryable: retryable(error) };
  }
}

export type LostResult = { ok: true } | { ok: false; error: string; retryable?: boolean };

/** Marks the proposal lost with a reason (mason-api `POST /:id/lost`; repeating the same reason is harmless). */
export async function markProposalLost(id: string, reason: string, note: string, key?: string | null): Promise<LostResult> {
  const auth = await session();
  if ("error" in auth) return { ok: false, error: auth.error ?? "Unavailable." };
  if (!UUID.test(id)) return { ok: false, error: "Save the proposal first." };
  const problem = lostProblem(reason, note);
  if (problem) return { ok: false, error: problem };
  try {
    await apiFetch(`/api/v1/internal/proposals/${id}/lost`, {
      method: "POST", token: auth.token, body: { reason, note: note.trim() || null }, headers: idempotencyHeaders(key, "lost")
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof ApiError ? message(error) : "The proposal could not be marked lost.", retryable: retryable(error) };
  }
}
