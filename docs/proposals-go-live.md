# Proposal Builder — go-live checklist

Goal: everything below is done and ticked **before** go-live day, so going live is one step (section 2) and rolling
back is one step (section 4). Nothing here is done by an AI session without the founder's yes: every item that
touches Production (env, Studio publish, deploys) is the founder's or the CTO's.

State recorded 9 Dec 2026 (web main after #39 + this change; mason-api main `9288a9b`, #58). Env values are never
written here: only names, and whether a name exists.

## 0. What "on" means

| Side | Switch | Off (today) |
| --- | --- | --- |
| mason-api (Vercel `aegis-living-api`) | `PROPOSALS_ENABLED=true` | every proposals route 404s (staff, public, price list) |
| mason-web (Vercel `aegis-living-web`) | `NEXT_PUBLIC_PROPOSALS_ENABLED=true` | `/crm/proposals/new` and `/p/…` 404, no CRM nav link, no Studio "Proposals" menu, server actions refuse |

`NEXT_PUBLIC_*` is baked in at build time: the web flag only takes effect with a new Production build. Both sides
must be on; the web alone shows a builder that cannot save.

## 1. Pre-flight (all ticked before go-live day)

### 1a. mason-api env (aegis-living-api, Production)

| Env | Needed | 9 Dec |
| --- | --- | --- |
| `PROPOSALS_SHEET_ID` | the founder's "Mason_Company" spreadsheet id | **not set** |
| `PROPOSALS_SHEET_TAB` | default `Pricing for Customers`; set only if the tab is renamed | default |
| `GOOGLE_SA_JSON` (secret) | the read-only service account's whole JSON key; the sheet shared with its `client_email` as Viewer | **not set** |
| `PROPOSALS_WEB_SIGNING_SECRET` (secret) | ≥ 32 chars, **the same value** as on aegis-living-web | set (Production + Preview) |
| `PROPOSALS_PUBLIC_BASE_URL` | `https://www.masoncompany.in` (share links `<base>/p/<token>`, Zoho Note) | set (Production + Preview); confirm the value |
| `PROPOSALS_ALERT_SLACK_WEBHOOK_URL` (secret) | price-list failure alerts; unset = log only | **not set** (recommended) |
| `PROPOSALS_ROUND_UP_STEP_RUPEES` | default 1000 (nearest …999); leave unset | default |
| `PROPOSALS_MANPOWER_SHIPPING_RUPEES` | fallback 5250, used only if the sheet lacks the two fixed lines; leave unset | default |
| `PROPOSALS_BLOB_READ_WRITE_TOKEN` (secret) | private PDF store; the web makes PDFs in the browser and does not need it | set |
| `ZOHO_*`, `ZOHO_SYNC_ENABLED` | Zoho Note on share (a failed note never fails the share) | set (Production) |
| `PROPOSALS_ENABLED` | **the go-live switch: leave unset until section 2** | not set |

### 1b. mason-web env (aegis-living-web, Production)

| Env | Needed | 9 Dec |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | the api origin | set |
| `PROPOSALS_WEB_SIGNING_SECRET` (secret) | the same value as the api | set (Production + Preview) |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash store for the `/p/` rate limit; without it on Vercel `/p/` **fails closed (503)** | set (Production + Preview) |
| `SANITY_API_READ_TOKEN` (secret) | staff Show family / share read draft copy | set |
| `NEXT_PUBLIC_SANITY_PROJECT_ID`, `_DATASET`, `_API_VERSION` | Sanity | set |
| `PROPOSALS_SHARE_ORIGIN` | optional; default `https://www.masoncompany.in` | default |
| `PROPOSALS_PAGE_RATE_LIMIT` | optional; default 30 page loads / IP / minute | default |
| `PROPOSALS_TRUST_PROXY_HEADERS` | **leave unset** (Vercel serves the domain directly; revisit if a proxy is ever put in front) | unset |
| `PROPOSALS_CONTENT_SOURCE`, `NEXT_PUBLIC_PROPOSALS_SW_DEV` | tests / dev only: **must not exist in Production** | absent |
| `NEXT_PUBLIC_PROPOSALS_ENABLED` | **the go-live switch: leave unset until section 2** | not set |

### 1c. Sanity (dataset `production`), published content

Studio lists the proposal types only when the web flag is on, so do this in Studio on a **Preview deployment with
`NEXT_PUBLIC_PROPOSALS_ENABLED=true`** (branch-scoped Preview env), never by turning the Production flag on early.

| Content | Needed | 9 Dec (public read of published docs) |
| --- | --- | --- |
| `proposalTemplate-v1` | published (the customer page 404s until it is) | published |
| … its `phoneTitle` and `trustChips` | set by hand (the seed skips existing docs); CMO signs off the phone headline | **not set** |
| `componentLibrary-<key>` × 14 | published, each with an approved benefit line (no `CMO TO WRITE:`) | all 14 published with benefit lines |
| `componentLibrary-long-vertical-grab-bar`, `-short-vertical-grab-bar` | optional: until published, Long/Short use the vertical grab bars copy and photos | not created (`--apply` creates them as drafts; a benefit line is needed before publish) |
| Component photos | published on each componentLibrary doc (`pnpm proposals:import-photos <folder> --apply` writes **drafts**; the CTO reviews and publishes) | **none published**; cards show the website photo or the line icon until then |

Photo import auth: `~/.mason-private/sanity-editor-token`, else the Sanity CLI login (`pnpm exec sanity login`); the
script prints only the auth source and role (administrator/editor needed). Photos: the founder-approved `drive-final/`
set is the first source; the CTO approved the 12 Dec sheet with changes (product shots contain on `#F6F2E7`, short-bar
duplicates dropped, silver when no colour). `--apply` writes DRAFTS; the CTO reviews and publishes in Studio.

### 1d. Price list (Google Sheet)

* Spreadsheet "Mason_Company", tab **"Pricing for Customers"**. The api reads **only column A** (row names) and
  **column I** (customer price per unit); cost columns G and H are never fetched.
* **Cell I3 must read exactly "Customer price per unit".** Until it does every read fails safe with
  `missing_columns`.
* Row names in column A, matched ignoring case and punctuation:
  `Short Verticals Grab bars`, `Long Vertical Grab Bar`, `L/Angled Grab bars`, `Flip-Up / Folding Bar`,
  `Anti-slip solution / coating`, `Anti-slip mats shower`, `Anti-slip mats post shower`,
  `Toilet seat support / raised seat / commode support`, `Shower seating stool`, `Two way locks`,
  `Corner safety solution`, `Drainage solution`, `Bathroom slippers`, `Total support solution`, `Key box`,
  plus the two fixed lines **`Shipping + Misc`** and **`Manpower`** (both or neither; their sum is the manpower +
  shipping line, ₹5,250 on 9 Dec). All 15 items must be present (Long and Short separately) or the whole list
  is refused (`missing_components`); the approved item names and keys are also accepted; unknown extra rows are
  ignored.
* Prices in rupees (₹ and commas stripped; formula results rounded to paise).
* Check before go-live, locally, with the service-account key in `~/.mason-private/google-sa.json`:
  `pnpm exec tsx scripts/proposals-sheet-check.ts <spreadsheetId>` (in a mason-api checkout). It prints only the
  header row, the data-row count and the validation result. **Pass:** it prints `validation: ok` with **15 priced
  rows**, **and** you confirm by eye that the rows "Shipping + Misc" and "Manpower" both exist with prices. The
  script does not require the two fixed lines (Production does: a sheet without them is refused live with
  `missing_fixed_lines`), so the eye check is part of the pass until the script requires them (api lane follow-up).

### 1e. Token and secret checks (pass/fail, no values printed)

| Check | How | Pass |
| --- | --- | --- |
| Google service account | the sheet check above | `validation: ok`, 15 priced rows, and both fixed rows seen in the sheet |
| Signing secret matches | on a Preview with both flags on: open a `/p/` link a few times, then read both logs | no api warning "Proposal web signature not accepted; limiting per IP" (`proposalWebSignature: invalid` = mismatch or clock skew) and no web warning `proposalWebSignature: secret_not_configured`. A mismatch is not an error page: every customer silently shares one per-IP bucket |
| KV store | on that Preview, `/p/` loads (not 503 `x-mason-limit: store-down`); 31 quick reloads give a 429 | 200, then 429 |
| Sanity read token | on that Preview, staff Show family shows the template copy | copy shown |
| Zoho | share a test proposal on that Preview: the chip says "Zoho note added" (or "pending") | not "not added yet" every time |
| Slack alert (if set) | api log on a deliberately bad sheet id on Preview | one alert, reason code only |

### 1f. Data and deploys

* mason-api migrations through `20261207000000_proposal_grab_bar_split_colour` are on Production (additive; the
  web needs `colour`). Confirm with `prisma migrate status` against Production (read-only) before go-live.
* Both mains green: mason-web unit + `pnpm test:e2e:proposals` (incl. the 7 Dec golden), mason-api tests.
  `e2e/proposals/real-api.config.ts` against a local mason-api on current main: **5/5 on 9 Dec** (api `9288a9b`).
* The founder's field test on a Preview with both flags on (create, price, Show family, share, colour, Accept or
  Lost) on a made-up lead, then its rows cleaned up (as on 7 Dec and 13 Dec).
* **A Preview field test also needs** (13 Dec findings; Production needs neither):
  * web branch env `PROPOSALS_SHARE_ORIGIN=<the Preview's web URL>`: share links default to
    `https://www.masoncompany.in/p/…`, which 404s while the Production flag is off;
  * the Preview's exact web origin in Sanity → API → CORS origins (no credentials). Card photos load with
    `crossOrigin="anonymous"` (the PDF needs it), and Sanity's image CDN sends CORS only to listed origins, so without
    the entry every photo is blocked. www.masoncompany.in, masoncompany.in and aegis-living-web.vercel.app are listed.
    Remove the entry at cleanup.
* Staff phones/tablets: signed in to the CRM once online after the deploy, so the offline bundle (price list,
  copy, photos) is cached before the first visit without signal.

## 2. Go-live (the one step)

With section 1 fully ticked and the founder's yes:

1. **aegis-living-api** Production: add `PROPOSALS_ENABLED=true`, then **Redeploy** the current Production
   deployment (env changes need a new deployment).
2. **aegis-living-web** Production: add `NEXT_PUBLIC_PROPOSALS_ENABLED=true`, then **Redeploy** (rebuild, not
   "use existing build cache" for env: the flag is compiled in).

API first: a web build that is on while the api is off shows a builder that cannot save.

**Smoke (5 minutes, founder present):** `/crm/proposals/new` loads for an admin and an agent; the total prices
from the sheet (staff price list version shown); Show family shows the published template; share gives a
`https://www.masoncompany.in/p/<token>` link that opens on a phone; `/p/<made-up token>` is a plain 404. If the
smoke creates a proposal on a real lead, mark it Lost ("Other: go-live smoke test") afterwards.

## 3. Watch (first day)

* api logs: `proposal_price_list_refresh_failed` (sheet problem; the last good list keeps serving), 5xx on
  `/api/v1/internal/proposals*`, `COLOUR_REQUIRED` refusals (expected now and then).
* web logs: `/p/` 503 `store-down` (KV), 429s (rate limit too low for a shared office IP?).
* Zoho: notes arriving on the leads that were shared.

## 4. Rollback

Turning either flag off hides everything; no data is deleted and nothing needs a database change.

**Web (fastest):** aegis-living-web → Deployments → the last Production deployment from before go-live →
**Instant Rollback** (its build has the flag off). Or remove `NEXT_PUBLIC_PROPOSALS_ENABLED` and Redeploy.
Effect: the builder and every customer link 404; already-sent links work again when the flag returns.
After an Instant Rollback, Vercel stops promoting new merges to main to Production automatically until a
deployment is promoted again (Deployments → the fixed build → Promote to Production): say so in the lanes, or the
next "merged = deployed" assumption is wrong.

**API:** aegis-living-api → remove `PROPOSALS_ENABLED` (or set `false`) → Redeploy. Effect: every proposals route
404s; proposals, price-list versions and events stay in the database.

**Notes:**
* Roll back **web first** (customers see a 404 rather than a broken page), then the api if the problem is there.
* Never down-migrate: the proposals migrations are additive and the old code ignores the new columns.
* Staff devices: work queued while the api is off is refused when it syncs (the routes 404) and **waits on the
  device**. Tell staff: **do not tap "Discard this change"** (discarding a refused save of a proposal made offline deletes that
  proposal) and **do not sign out while items are waiting** (signing out deletes the device's whole offline
  database, queued unsynced work included). Once the api is back on, they tap "Try again". Before a planned
  rollback, ask staff to come online and let the badge clear first.
* The price list: a bad sheet edit does not need a rollback; fix the sheet (the api keeps serving the last good
  version meanwhile and alerts).

## 5. Open items on 9 Dec (block go-live until ticked)

1. api: `PROPOSALS_SHEET_ID` + `GOOGLE_SA_JSON` set, sheet shared with the service account, I3 heading added, sheet
   check valid (1a, 1d).
2. Sanity: `phoneTitle` + `trustChips` on `proposalTemplate-v1` (CMO-approved phone headline) (1c).
3. Photos: CTO approves the 12 Dec contact sheet + editor token → `--apply` (drafts) → CTO publishes; optional but the cards show icons
   without them (1c).
4. Optional: Long/Short library documents with their own benefit lines (1c).
5. Recommended: `PROPOSALS_ALERT_SLACK_WEBHOOK_URL` on the api (1a).
6. Founder's Preview field test with both flags on, then cleanup (1e, 1f).
