import { NextResponse, type NextRequest } from "next/server";
import { getCrmSessionToken, getCurrentStaffUser } from "../../../../../lib/crm";
import { proposalsEnabled } from "../../../../../lib/proposals/flag";
import { loadProposalContent } from "../../../../../lib/proposals/content";
import { fetchStaffPriceList, PRICE_LIST_ETAG_HEADER } from "../../../../../lib/proposals/price-list";
import type { OfflineBundle } from "../../../../../lib/proposals/offline/bundle";

/* What the staff screen needs to work with no signal: the proposal copy and component library (staff preview:
   drafts over published, like "Show family"), the staff price list with the pricing rule, and who is signed in
   (a different staff member on the tablet clears the offline data). No customer data. The service worker keeps
   the last good copy (network first).

   Price list: the tablet sends the ETag of the copy it holds (x-price-list-etag); mason-api answers 304 when it is
   current, and the bundle then carries no list ("unchanged") and the tablet keeps its own copy (IndexedDB). An
   unavailable list ("unavailable") also leaves the tablet's copy in place. */

export const dynamic = "force-dynamic";

const headers = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };

export async function GET(request: NextRequest) {
  if (!proposalsEnabled()) return new NextResponse(null, { status: 404 });
  const user = await getCurrentStaffUser();
  const token = await getCrmSessionToken();
  if (!user || !token) return NextResponse.json({ error: "Sign in again." }, { status: 401, headers });

  const list = await fetchStaffPriceList(token, request.headers.get(PRICE_LIST_ETAG_HEADER));
  if (list.status === "unauthorized") return NextResponse.json({ error: "Sign in again." }, { status: 401, headers });

  let content = null;
  try {
    content = await loadProposalContent({ preview: true });
  } catch {
    content = null;
  }
  const bundle: OfflineBundle = {
    staff: { id: user.id, role: user.role },
    content,
    priceList: list.status === "fresh" ? list.priceList : null,
    pricing: list.status === "fresh" ? list.pricing : null,
    priceListStatus: list.status,
    priceListEtag: list.status === "fresh" || list.status === "unchanged" ? list.etag : null,
    fetchedAt: new Date().toISOString()
  };
  return NextResponse.json(bundle, { headers });
}
