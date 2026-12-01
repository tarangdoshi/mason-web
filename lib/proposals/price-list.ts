import { getPublicApiBaseUrl } from "../api";
import { isPriceList, isPricingConfig, type PriceList, type PricingConfig } from "./pricing";

/* The staff price list for offline pricing (mason-api `GET /api/v1/internal/proposals/price-list`, gap 7):
   `{data: {version, entries, config}}` with an `ETag`; `If-None-Match` answers 304 when the tablet's copy is
   current. Server only (the staff session token never reaches the browser). */

export const PRICE_LIST_PATH = "/api/v1/internal/proposals/price-list";
/** Request header the staff screen sends the offline-bundle route with the ETag of the copy it holds. */
export const PRICE_LIST_ETAG_HEADER = "x-price-list-etag";

export type StaffPriceList =
  | { status: "fresh"; priceList: PriceList; pricing: PricingConfig; etag: string | null }
  | { status: "unchanged"; etag: string }
  | { status: "unavailable" }
  | { status: "unauthorized" };

/** An ETag worth forwarding: a short visible-ASCII token (quoted or W/-prefixed), never anything else. */
export function cleanEtag(value: string | null | undefined): string | null {
  if (!value) return null;
  const etag = value.trim();
  return etag.length <= 200 && /^(W\/)?"?[\x21\x23-\x7e]+"?$/.test(etag) ? etag : null;
}

export async function fetchStaffPriceList(token: string, etag: string | null, fetchImpl: typeof fetch = fetch): Promise<StaffPriceList> {
  const headers = new Headers({ Accept: "application/json", Authorization: `Bearer ${token}` });
  const known = cleanEtag(etag);
  if (known) headers.set("If-None-Match", known);
  let response: Response;
  try {
    response = await fetchImpl(`${getPublicApiBaseUrl()}${PRICE_LIST_PATH}`, { headers, cache: "no-store" });
  } catch {
    return { status: "unavailable" };
  }
  if (response.status === 304 && known) return { status: "unchanged", etag: cleanEtag(response.headers.get("etag")) ?? known };
  if (response.status === 401) return { status: "unauthorized" };
  if (!response.ok) return { status: "unavailable" };
  try {
    const body = (await response.json()) as { data?: PriceList & { config?: unknown } };
    const { config, ...list } = body.data ?? ({} as PriceList & { config?: unknown });
    if (!isPriceList(list) || !isPricingConfig(config)) return { status: "unavailable" };
    return { status: "fresh", priceList: { version: list.version, entries: list.entries }, pricing: config, etag: cleanEtag(response.headers.get("etag")) };
  } catch {
    return { status: "unavailable" };
  }
}
