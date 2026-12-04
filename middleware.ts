import { NextResponse, type NextRequest } from "next/server";
import { proposalsEnabled } from "./lib/proposals/flag";
import { clientIp, limitPageView, STORE_DOWN_HEADER, STORE_DOWN_RETRY_SECONDS } from "./lib/proposals/rate-limit";

/* Runs only for the customer proposal page (/p/…): a per-client-IP limit before the page renders and makes its
   signed call to mason-api (lib/proposals/rate-limit.ts). Does nothing while the Proposal Builder flag is off. */

export const config = { matcher: ["/p/:path*"] };

const QUIET_HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };

export async function middleware(request: NextRequest) {
  if (!proposalsEnabled()) return NextResponse.next();
  // The page is dynamic, so Next would render it (and make the signed API call) for any method. Only GET and
  // HEAD are real; refusing the rest here means nothing reaches the signed call without passing the limit.
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new NextResponse(null, { status: 405, headers: { allow: "GET, HEAD", ...QUIET_HEADERS } });
  }
  const ip = clientIp(request.headers);
  const dbg = (extra: string) => { const r = NextResponse.next(); r.headers.set("x-ft-debug", `vercel=${process.env.VERCEL ?? "unset"};kv=${process.env.KV_REST_API_URL ? 1 : 0};ip=${ip ? (ip.includes(":") ? "v6" : "v4") : "none"};${extra}`); return r; };
  if (!ip) {
    if (process.env.VERCEL !== "1") return dbg("pass-no-ip");
    // On Vercel the edge always sets the IP headers: a request without them cannot be limited, so refuse it
    // (fail closed). Elsewhere (local dev without a trusted proxy) there is nothing to key on.
    if (process.env.VERCEL === "1") return unavailable(STORE_DOWN_RETRY_SECONDS);
    return NextResponse.next();
  }
  const result = await limitPageView(ip);
  if (result.ok) return dbg(`count=${result.count};limit=${result.limit}`);
  if (result.storeDown) return unavailable(result.retryAfterSeconds);
  return new NextResponse("Too many requests. Please wait a minute and open the link again.", {
    status: 429,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "retry-after": String(result.retryAfterSeconds),
      ...QUIET_HEADERS
    }
  });
}

/** The limit could not be checked (rate store down or not configured): refuse rather than skip limiting. */
function unavailable(retryAfterSeconds: number) {
  return new NextResponse("This page is busy right now. Please open the link again in a moment.", {
    status: 503,
    headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(retryAfterSeconds), [STORE_DOWN_HEADER]: "store-down", ...QUIET_HEADERS }
  });
}
