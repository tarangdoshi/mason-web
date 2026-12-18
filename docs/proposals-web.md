# Proposal Builder v1 — web, Phases 1, 2 and 3

Status: **dark**. Pairs with the mason-api design note `docs/proposals.md` (api lane, branch
`feat/proposal-builder-v1`). Nothing here is visible unless `NEXT_PUBLIC_PROPOSALS_ENABLED=true`
**and** the API has `PROPOSALS_ENABLED=true`.

## Flag

| Env | Default | Effect when not exactly `true` |
| --- | --- | --- |
| `NEXT_PUBLIC_PROPOSALS_ENABLED` | unset (off) | `/crm/proposals/new` returns 404, the CRM nav has no "New proposal" link, the Studio has no "Proposals" menu, and the server actions refuse. |

`NEXT_PUBLIC_*` is baked at build time, so turning it on needs a redeploy. No Production env value is
added by this change.

## Sanity

Two document types, registered always (harmless when unused) but listed in Studio only when the flag is on.
Studio cannot create, duplicate, delete or unpublish them; `pnpm proposals:seed` creates them as **drafts**
for founder review.

* `componentLibrary` — ID `componentLibrary-<key>`, one per approved component. `key` and `name` are
  read-only, and `name` must equal the approved name for its key exactly (`lib/proposals/components.ts`,
  tested against `docs/PRODUCT_CATALOGUE_2026-10-13.md`). Editable: benefit line (required), description,
  photos (≤ 6), icon, complimentary flag (display only — pricing follows the sheet's Complimentary column;
  api open question 3).
* `proposalTemplate` — ID `proposalTemplate-<version>`, `version` like `v1` (matches `templateVersion` on
  the Proposal row). Page copy (3-page copy with the placeholders `{customerName}`, `{date}`, `{essentialPrice}`, `{addonPrice}`, `{addonName}`; `addonName` defaults to "Safety Add-on"), payment terms (≥ 1), what-happens-next steps (≥ 1), **disclaimer (required, whitespace refused)**.

Seed copy lives in `content/proposals/seed.ts` (approved 20 Nov copy; 5 approved benefit lines, 9 marked `CMO TO WRITE:` which Studio refuses to publish; Drainage clearance and EVA slippers complimentary by default). The 15 drafts were applied to the production dataset on 21 Nov (drafts only). With a Sanity read token, the dry run reports each document as "exists, skip" or "would create draft".

## Staff screen `/crm/proposals/new`

Tablet-first (portrait iPad / Android tablet: single column with the totals stuck to the bottom;
landscape: list beside sticky totals), works on phones. All controls ≥ 44 × 44 px; inputs use 16 px text
so iOS does not zoom.

* Customer: display name (API rules mirrored: ≤ 80 chars, no phone number, no email), Zoho Lead ID
  (prefilled from `?zohoLeadId=`; fixed once saved), proposal date (saved with the draft),
  bathrooms 1–10.
* 15 items in the approved order (the 14 components, with vertical grab bars as two items, **Long** and **Short**,
  since mason-api #58): Recommended / Already present / Declined; for recommended items, quantity 1–20 (starting
  at the sheet/catalogue quantity: Long 1, Short 2, Drainage clearance 4, else 1), optional variant, Essential /
  Add-on. A draft kept on the tablet from before the split is upgraded on load (`upgradeDraft`: a Short/Long
  variant becomes that item; a bare vertical grab bars row becomes both at their defaults).
* **Grab-bar colour** (mason-api #58, `colour`: `black | gold | rose_gold | silver`, null = not chosen): one choice
  for every grab bar on the proposal (Long/Short vertical, L-shaped Shower grab bar, Flip-up Toilet support bar),
  in its own panel shown while a grab bar is recommended. It never changes the price, so it is not part of the
  pricing key: before the first save it goes with the create; after that it is saved on its own as `PATCH {colour}`
  (Idempotency step `colour`), allowed on a draft **and on a shared proposal** (the link stays, no re-price, an
  admin override stays). With no signal it is queued (a `colour` op; repeated changes collapse into one). Optional
  before Share (the page then says "Colour: to be chosen"); **required before Accept** when the chosen option
  includes a grab bar (Essential = essential-tier and complimentary lines; Essential + Add-on = every recommended
  line, as the API's `optionHasGrabBar`): the tablet refuses first, and the API's `422 COLOUR_REQUIRED` reads the
  same: "Choose the grab-bar colour before accepting this option." Fixed once accepted (`NOT_DRAFT`).
* Live totals: staff press **Save draft and price** once (so a half-typed Zoho Lead ID is never saved); after
  that every change (debounced 400 ms, one request at a time) PATCHes the draft and calls `POST /:id/price`;
  totals dim while an update is pending. A failed pricing round dims the totals, shows the reason and a
  **Price not updated, tap to retry** button (no silent retry), and clears any override shown. Shows Essential and Essential + Add-on (or "No add-ons"), the price-list version,
  and "Covers N bathroom(s). Other rooms: quoted after inspection."
* ADMIN only: override Essential and/or Add-on with a reason of ≥ 10 characters (`POST /:id/override`).
  Hidden for AGENT and refused by the server action and the API. Any later edit re-prices and clears it
  (API behaviour), and the screen says so.

* Once priced: **Show family**, **Download PDF** and **Share with customer** (Phase 2, below). Sharing asks
  for confirmation, because the API locks a shared proposal; the screen then locks too.

## Phase 2 — customer page, Show family, PDF, share, viewer events

One presentational component, `components/proposals/ProposalDocument.tsx`, renders the approved 20 Nov
3-page design (A4 794×1123 per page; #84422C / #FCF9F4; Newsreader with optical sizes + Manrope). The pure
builder `lib/proposals/document.ts` turns the API's proposal view plus the Sanity copy into that document, so
the customer page, Show family and the PDF can never disagree.

* **Content**: copy from `proposalTemplate` (v1) and benefit lines/photos from `componentLibrary`. The customer
  page reads **published** documents only; staff preview (Show family, PDF, share) reads drafts over published
  (needs `SANITY_API_READ_TOKEN` server-side). A benefit line still marked `CMO TO WRITE:` is never shown (the
  name and quantity are). The disclaimer always shows; if the template's is ever blank, the approved text is used.
  Canonical names always come from `lib/proposals/components.ts`. Complimentary items carry "Complimentary";
  the add-on card lists items without prices (one package). Declined and already-present items never appear.
  Long proposals switch to a compact density (all 14 components still fit three A4 pages); a page that would
  still overflow grows rather than clipping (and gets a taller PDF page).
* **Customer page `/p/<token>`** (`app/p/[token]`): server-rendered from `GET /api/v1/public/proposals/:token`.
  404 (plain) for: flag off, malformed token, unknown/revoked/draft token (API 404), unpriced proposal, or no
  published template. Title "Your proposal | Mason Company" (static: no customer data in `<title>` or the
  URL); `noindex, nofollow` meta plus `X-Robots-Tag`, `Referrer-Policy: no-referrer` and `Cache-Control:
  private, no-store` on `/p/*` (`next.config.ts`). Responsive: A4 at full size from 834 px wide (tablets in
  landscape), A4 scaled to fit from 600 px, and stacked reflowed pages on phones.
* **Viewer events** (`lib/proposals/viewer-events.ts`) to `POST /api/v1/public/proposals/:token/events`:
  `opened` once per load; `viewed` every 15 s while the page is visible, with `durationMs` = visible time since
  the previous `viewed` (they add up to reading time; a partial spell ≥ 1 s is sent on hide; hidden time never
  counts; capped at the API's 4 h); `option_chosen` when an option card is tapped. Sent with
  `credentials: "omit"` as a `text/plain` JSON body (a CORS simple request; no API change needed). The page sets
  no cookies. Under Do Not Track no heartbeats are sent (opened and option_chosen still are).
* **Show family** (staff): full screen, wake lock held (re-taken when the tab returns), the customer document
  only, with one quiet close button (or Esc). Leaving browser full screen keeps the view open.
* **PDF** (`lib/proposals/pdf.ts`): drawn in the browser from an offscreen A4 copy of the same component
  (html-to-image → jsPDF, JPEG at 2×, ~0.8 MB). The libraries load with the staff screen and the fonts are
  captured with the first proposal load, so once a proposal has been loaded the PDF is made offline. Filename `Mason-Proposal-<YYYY-MM-DD>.pdf`;
  no customer name in the filename or PDF metadata. Measured against the page: 0.3–0.6% of pixels differ (JPEG
  and resampling only). Two traps handled: html-to-image writes font sizes as floor(size) − 0.1 px (the
  document uses whole-pixel sizes and the PDF step restores them), and the site's Newsreader and the proposal's
  Newsreader share a family name (only the proposal instance's faces are embedded).
* **Share** (staff): confirm → `POST /:id/share` (DRAFT → SHARED; the API records the `SHARED` event) → PDF →
  **Send to customer** (`navigator.share({ files: [pdf], url, text })`, a separate tap because share sheets
  need a fresh gesture). Without file sharing: **Download PDF** + **Copy link** (the link is also shown).

* **Details from review**: a proposal with no date (staff cleared it) renders "Proposal" with no date, and the
  PDF filename uses today's date. Customer links always use `PROPOSALS_SHARE_ORIGIN` (server env, default
  `https://www.masoncompany.in`), never the CRM's own host. The builder locks the moment Share is tapped.
  Component photos are inlined (data URLs) when a proposal is loaded, so offline PDFs keep them. Leaving into
  the back/forward cache stops reading time; returning resumes it. The wake lock is released even if the view
  closes while it is being requested.

## Phase 3 — offline, Customer accepts, Lost

Everything below is dark: it lives on flag-gated pages (404 when `NEXT_PUBLIC_PROPOSALS_ENABLED` is off), and
nothing registers the service worker unless one of those pages is open.

### Offline (installable staff screen)

* **Install**: `/crm/proposals/new` links `public/proposals.webmanifest` (scope `/crm/proposals/`, standalone,
  icons rendered from the brand mark). On an iPad: Share → Add to Home Screen.
* **Service worker** `public/proposals-sw.js`, registered twice: scope `/crm/proposals/` (staff) and `/p/`
  (customer page). Production builds only; `NEXT_PUBLIC_PROPOSALS_SW_DEV=true` enables it on a dev server
  (Playwright only). Served `no-cache` so a fix reaches tablets on the next visit. Caches:
  * `mason-proposals-shell-v1`: the builder page (stored without its query string; the lead id is read again
    in the browser), the hashed `/_next/static` files, the manifest and icons.
  * `mason-proposals-data-v1`: `GET /crm/proposals/offline-bundle` (the template and component library as staff
    preview sees them, the last good price list with the pricing rule, and the signed-in staff id; no customer
    data) and the component photos (fetched once when the bundle loads, as JPEG and WebP).
  * `mason-proposals-open-v1`: the one customer page last opened, replaced by the next.
  POSTs (server actions) are never cached.
* **Queued work** lives in IndexedDB (`mason-proposals-offline`), not the SW cache: saves, share, accept and lost,
  plus the open proposal while it has queued work (so an offline reload carries on). Saves for one proposal
  collapse into one. It syncs on the browser's `online` event, every 20 s while anything waits, and on load,
  one op at a time, in order, one sync per device (Web Locks; an IndexedDB lease where they are missing). Each
  op is removed once the API confirms it, unless it changed meanwhile: an edit made while its save was being
  sent is kept and sent next. A draft first saved offline records its server id before anything else, so a retry
  PATCHes and never creates a second draft. A refused op (e.g. a variant the price list does not have) holds back
  only the later ops of that proposal and shows "Not synced" with Try again / Discard; discarding a share,
  accept or lost undoes it on screen. If the server prices a draft differently from the tablet, a queued share
  or accept for it waits ("check the new totals with the family, then Try again"), so nothing reaches the
  customer at a price they were not shown. Attempts that keep failing while the browser is online (an
  out-of-date page after a deploy) ask staff to reload. The badge reads "Waiting for signal: N items"
  (offline) or "Syncing: N items".
* **Pricing with no signal** uses `lib/proposals/pricing.ts`, a copy of the api engine. The server stays the
  authority: the queued save is re-priced by the API on sync, and staff are told if its totals differ. The
  staff price list (`GET /internal/proposals/price-list`, mason-api #56) is kept on the tablet (IndexedDB) with
  its ETag; the offline-bundle route forwards it as `If-None-Match` (header `x-price-list-etag`), and a 304
  ("unchanged") keeps the tablet's copy, as does a list the API cannot serve. With no list on the tablet at all,
  no total is shown offline, but the draft is still kept and synced, and the server prices it on return.
* **No duplicates (Idempotency-Key)**: every queued item carries its own key, sent on every retry of it
  (`<item>.v<draft version>:<create|save|share|accept|lost>`; online actions get one per tap). The first create
  for a proposal made offline (key and draft) is kept until its server id is known and resent exactly, so a
  create whose answer was lost is replayed by the API, never run twice, even after further edits (the newer draft
  follows as a PATCH). `409 IDEMPOTENCY_IN_PROGRESS` and `503 IDEMPOTENCY_OUTCOME_UNKNOWN` mean retry later: the
  item stays queued (an online action that gets one, or loses its answer, is queued with the same key, so the
  queued retry sends the identical header). While an online create's outcome is unknown the Zoho Lead ID stays
  fixed (the replay uses it); a create the API refuses releases its recorded attempt. Configuration 503s
  (`SHARE_LINKS_NOT_CONFIGURED`, `PDF_STORAGE_NOT_CONFIGURED`, `PAYMENTS_SCHEMA_NOT_READY`) are shown, not queued.
* **Show family and the PDF** with no signal build the document on the tablet (`lib/proposals/offline/bundle.ts`,
  the same builder as the server's). A queued share makes the PDF straight away; the customer link appears once
  the share has synced.
* **Logout** deletes the IndexedDB database and every `mason-proposals-*` cache, and unregisters the worker; it
  warns first if anything has not synced. It runs whenever such data exists, flag on or off. A different
  staff member opening the screen on the same tablet clears the previous one's data (the worker and app
  shell stay). The default proposal date is computed on the tablet, so an offline copy from another day is
  not stale.

### Offline pricing

The local engine must give the same totals as mason-api: totals rounded to the **nearest** k·₹1,000 − ₹1
(`roundToNines`, halfway up, never below ₹999; mason-api #57), lines carrying the item key and its `canonical`
component. `lib/proposals/fixtures/pricing-cases.json` is a byte-for-byte copy of mason-api
`src/proposals/fixtures/pricing-cases.json` as of #58 (17 cases, synthetic prices, Long/Short items, the
pre-split key refused) with the **api engine's own outputs**; `lib/proposals-phase3.test.ts` checks the local engine
reproduces every one. When the api engine changes: run the api's `priceProposal` over the fixture's inputs,
write the outputs back, and make the local copy pass. The api lane is asked to add the same fixture to its tests
(done in mason-api #56: `src/proposals/fixtures/pricing-cases.json`, identical), so a change on either side fails a test.

### Customer accepts

Shown after Show family (or once shared), in its own "Customer decision" panel: "Essential" / "Essential +
Add-on" → a confirmation step with the amount → share first if needed (the API accepts SHARED only) →
`POST /:id/accept {option}` → the payments case `/crm/payments/<commercialCaseId>` opens so staff can create
the Razorpay links. **Who may accept** (mason-api #56): an admin always; an agent on a lead assigned to them at
the computed price. An overridden price is refused for agents before anything is shared; the API decides the
rest. `ADMIN_REQUIRED_OVERRIDE`, `NOT_ASSIGNED`, `CASE_NOT_ASSIGNED_TO_AGENT`, `ADMIN_REQUIRED_EARLIER_DECISION`
(and `ADMIN_REQUIRED_LIVE_LINKS`) read "Ask Tarang or Pranay to approve."; `409 COLLECTION_ON_EARLIER_PROPOSAL`
reads "An earlier proposal has a payment; ask an admin."; `422 COLOUR_REQUIRED` reads "Choose the grab-bar colour
before accepting this option." (`lib/proposals/api-errors.ts`; checked on the tablet first, see the colour above). An unassigned agent's
Accept is refused after the share (the web cannot know the assignment), so the proposal stays shared. With no
signal, share and accept are queued and the "Open the payments case" link appears after sync.

### Lost

"Mark as lost" → reason (Price, Timing, Family decision, Not needed, Went elsewhere / did it themselves, No
response, Other; keys `price`, `timing`, `family_decision`, `not_needed`, `went_elsewhere`, `no_response`,
`other`; `lib/proposals/lost.ts`, CTO list 1 Dec) and a note (required for Other; no phone numbers or emails) → confirmation → closed
(`POST /:id/lost`; the customer link stays live, showing "lost"). Queued when offline.

### Photos on old Safari

Photos are requested with an explicit format: a `<picture>` with a WebP source and a JPEG `<img>` fallback
(Safari before 14 has no WebP; a shared CDN cache can also serve the wrong `auto=format` variant). The PDF
always uses the JPEG. `AbortSignal.timeout` falls back to an AbortController where it is missing (Safari < 16).

## Go-live hardening

* **Signed calls** (`lib/proposals/web-signing.ts`): the customer page's server-side view fetch carries
  `x-mason-web-ts` + `x-mason-web-signature` (HMAC-SHA256 of `${ts}\n${METHOD}\n${path}` with
  `PROPOSALS_WEB_SIGNING_SECRET`, the same value as on aegis-living-api; at least 32 characters or it counts as
  unset). mason-api then limits per share token instead of per Vercel IP. A unit test pins the format to a
  vector generated from mason-api's own `signWebRequest`. Only the server signs: the browser's viewer events stay
  unsigned and the API limits them per real customer IP. With the secret unset, calls go unsigned and a warning
  is logged once.
* **Per-client-IP limit before signing** (`middleware.ts`, `lib/proposals/rate-limit.ts`): `/p/…` only, and only
  while the flag is on. 30 page loads per IP per minute (`PROPOSALS_PAGE_RATE_LIMIT`), then a plain 429 with
  `Retry-After` (the service worker shows a returning customer their saved copy instead). Any method other than
  GET/HEAD is a 405: the page is dynamic, so Next would otherwise render it, and make the signed call, for a POST.
  **Client IP:** Vercel's `x-real-ip`, falling back to the first `x-forwarded-for` entry. Both are written by
  Vercel's edge, and www.masoncompany.in is served by Vercel directly with no Cloudflare or other proxy in front
  (CTO domain check, 1 Dec), so they carry the customer's own IP. If a proxy is ever put in front, revisit this:
  every customer would share the proxy's few IPs. Off Vercel the headers are trusted only with
  `PROPOSALS_TRUST_PROXY_HEADERS=true`. IPv6 is keyed on its /64, and keys are an HMAC with the signing secret,
  so they never reveal IPs.
  **Store:** Upstash Redis from the Vercel Marketplace, connected to aegis-living-web for Production and Preview
  (`KV_REST_API_URL`, `KV_REST_API_TOKEN`), so the limit holds across Edge instances. Off Vercel without it
  (local dev, tests), an in-memory window.
  **Fails closed:** if the store errors or times out (1.5 s), or on Vercel no store is configured, or (on Vercel) a
  request has no client IP, middleware answers **503** with `Retry-After: 15` instead of letting the request through
  unlimited. That 503 carries `x-mason-limit: store-down`; only then (and on a 429) does the service worker show a
  returning customer the copy they opened before. Store errors are logged at most once a minute per instance.
* **Zoho note on share**: the share response's `zohoNote` shows as a neutral chip — "Zoho note pending",
  "Zoho note added" or "Zoho note not added yet" — never as an error (the share itself succeeded).

Env: `PROPOSALS_WEB_SIGNING_SECRET` is already set (sensitive) on aegis-living-web and aegis-living-api.

**Pre-flight (1 Dec):** both earlier gates are closed. The domain check is done (Vercel serves the domain
directly), and Upstash Redis is connected to aegis-living-web for Production and Preview. The flag stays off in
Production until the founder's field test on a Preview deployment passes.

## Phone-first (CTO update, 1 Dec)

The field team uses phones, not tablets. Everything below is screen-only: the A4 PDF (`mode="a4"`) is unchanged.

* **Customer page `/p/[token]` at ≤ 430 px:** one column. Component cards show the visual on top at 16:9, then
  name + qty, then the benefit line. The trust band is one row of 3 chips (`optionsPage.trustChips`, Studio: "Trust
  chips on phones", each ≤ 28 characters; seeded "Mason-trained technicians · No renovation · No hidden charges";
  falls back to the reassurance titles). An optional phone headline (`optionsPage.phoneTitle`, ≤ 40 characters)
  replaces the title on phones. The "Most complete" badge is hidden below 375 px, where it would crowd the option
  heading. The full disclaimer stays at the end, 12 px, never collapsed.
* **Sticky bottom bar** (≤ 430 px) with both prices and a **Choose this option** button per option: it logs
  `option_chosen`. There is no customer self-accept: staff record the Accept. A proposal without an add-on has one
  price and one button.
* **After a choice (founder, field test 13 Dec):** a confirmation names the option and price ("You've chosen the
  Essential Package, ₹14,999. Mason will call you to confirm the details and the installation date.", placeholder
  wording until the CMO approves it; `lib/proposals/chosen.ts`). It is in the bar on phones and under the document on
  wider screens. The chosen button becomes "✓ Chosen" (outlined, not tappable) and the other "Switch to this option".
  Choosing the current option again sends nothing; each real change sends one `option_chosen`. The choice is
  remembered on that device (localStorage per link), with no new event on reload.
* **Staff screen at 360–430 px:** tighter panels and rows for one-thumb use, plus a slim sticky totals bar
  (Essential, + Add-on, "Next ↓"). It sits just before the full totals, so it scrolls away when they come into view.
* **Icon placeholders:** a component with no photo (see "Photos" below) shows a line icon in Mason colours
  (`components/proposals/ComponentIcon.tsx`, 24×24, `currentColor`). These are placeholders until the CMO's SVG
  set arrives; swap the paths in that one file.
* **Before the flag goes on (Studio):** the seed never overwrites a template that already exists, so set
  "Title on phones" (seeded "Steadier support, where you need it", 35 characters; the CMO may change it) and the 3
  "Trust chips on phones" on the existing `proposalTemplate` v1 by hand. Without them, phones show the full
  41-character title and the reassurance titles ("Simple pricing" rather than "No hidden charges").
* **Tests:** Playwright projects `phone-360` (Galaxy S8, phone spec only), `iphone-14`, `iphone-15` (Chromium device emulation) and `android-phone` (Pixel 7)
  run `phone.spec.ts` with the customer and staff specs. `webkit-iphone-15` runs the `@main` flows in real WebKit
  (run `pnpm exec playwright install webkit` once).

## Photos (CTO decision, 7 Dec)

**Which photo a card shows** (`lib/proposals/photos.ts` `choosePhoto`). The customer page, Show family, the PDF and
the offline precache all use the same choice:
1. **The component's own photos** (`componentLibrary.photos`), **published only**, staff preview included: Show
   family, share and the offline bundle read draft *copy* but published *photos*, so a photo the import script put
   on a draft never reaches a family until the CTO publishes it. Old entries (an image at the top level) count as
   product shots. When the proposal records a grab-bar colour (`colour`), a photo in that colour comes first;
   then product shots before install shots; then (CTO, 8 Dec) the largest short side (Sanity asset metadata), the
   array order only breaking ties. `scene` photos (a whole bathroom) are never a card photo.
   **Long/Short vertical grab bar** use their own componentLibrary document (`long-vertical-grab-bar`,
   `short-vertical-grab-bar`) when it has photos or copy, else the `vertical-grab-bars` document's; the line icon is
   the canonical one.
2. **Else the website's package-item photo** (`packageFeature.image`) for the same canonical key
   (`packageFeature.key` = component key; never matched by display text). An item still on its bundled website
   photo (`image.fallbackSrc`, a same-origin path) counts, as it does on the website.
3. **Else the line icon** (`components/proposals/ComponentIcon.tsx`), now also in the PDF.

**Photo entries** in Studio are `{ image (hotspot), kind: product | install | scene, colour?: black | gold | rose_gold |
silver, alt }`, plus a hidden `sha256` set by the import script. An image under 300 px on its short side is
flagged (CTO, 7 Dec: some catalogue crops are 317–480 px).

**Card design** (approved 7 Dec proposal):
* **A4 / PDF and tablet:** a portrait photo on the left (120×160, 12 px radius), then name, × qty and the
  benefit line, on a #F0EDE8 card. At that size page 2 holds 6 essential cards and page 3 holds 2 add-on cards
  (one row beside the panels, price strip and disclaimer). Above either, or above 9 lines in an option, the
  document uses the same card at 60×80 (compact density). **Add-on cards (CTO, 8 Dec):** 3–4 → compact 60×80,
  sharing page 3 with the price strip and next steps; **5 or more → the add-on gets page 3 to itself (still 60×80)
  and "What happens next", payment terms and the disclaimer move to a 4th page** (`documentPages`; footers read
  "n of 4"). The 42×56 card is gone. Checked by the Playwright fit test (6 + 2 regular on 3 pages; 4 add-ons compact
  on 3; 6 add-ons on 4).
* **Grab-bar cards** start their body with "Colour: Rose Gold." or "Colour: to be chosen." (`doc.colourLine`).
* **Phones:** the photo on top at 16:9.
* **Fit (CTO, 12 Dec):** a library photo of kind "product" is shown whole (contain) on the founder's backdrop
  `#F6F2E7` (`PRODUCT_BACKDROP`, sampled from the drive-final edges): Sanity pads it to the card's shape (`fit=fill&bg=`),
  and the card's CSS contains it too, so A4, phone and PDF match. Install shots and website photos fill the card (cover).
* **Tall photos on phones (go-live test, 18 Dec):** the 16:9 phone crop of a photo known to be taller than wide (Sanity
  pixel size) kept only a slice of it (an L-shaped bar lost its foot, a long bar showed as a stub). `phoneFit` shows such
  a photo whole on the phone, padded with `PRODUCT_BACKDROP` like a product shot; landscape photos, photos of unknown size
  and website photos still fill the frame, and the A4 / tablet 3:4 crop is unchanged. The offline precache asks for the
  same phone URL (`phoneUrl`).
* **No colour yet:** the Long/Short vertical bars (and the pre-split vertical grab bars) show the silver shot; with
  none, any photo by the usual rule.
* **Crops (cover):** Sanity crops around the editor's focal point, 240×320 for the portrait and 960×540 for 16:9. The PDF
  only ever gets the portrait crop, even when it is made on a phone.

**Offline:** the staff screen precaches every photo a card could pick, in both crops, for every component (any
grab-bar colour). The service worker keeps up to 320 photo responses (16 library documents × 5 candidates × 2 crops × 2
formats, the worst case). Same-origin website photos (`fallbackSrc` paths) are cached too: the precache fetches
them with no "image" destination, so the worker matches them by file extension.

**Import:** `pnpm proposals:import-photos <folder> [--apply]`.
* **File names:** `<component-key>[_<colour>]_<product|install|scene>_<nn>.jpg`. Keys: the 14 components and the
  Long/Short items.
* **Dry run by default:** lists upload / skip / REJECT per file.
* **Refused:** unknown keys or colours, unreadable JPEGs, and anything under 300 px on its short side.
* **Skipped:** a file whose SHA-256 is already on the component, or earlier in the folder.
* **Also refused:** a key with no componentLibrary document (found by `key`, whatever its id), except the two
  Long/Short items: for those `--apply` creates the draft `drafts.componentLibrary-<key>` (key and approved name
  only; the CTO adds the benefit line, which Studio requires, and publishes). A warning when a component would pass
  Studio's limit of 12 photos.
* **Aliases:** `vertical-grab-bar-short` / `-long` (the 7 Dec proposal's names) map to `short-vertical-grab-bar` /
  `long-vertical-grab-bar` (mason-api #58), not `vertical-grab-bars`.
* **`--apply`:** finds the component's document first (nothing is uploaded for a missing one), uploads the images
  and appends them to that document's draft. The draft is created from the published document with
  `createIfNotExists` (a draft opened in Studio meanwhile is kept). Nothing is published: the CTO publishes in Studio.
* **Credentials:** token from `~/.mason-private/sanity-editor-token`, else the Sanity CLI login session
  (`pnpm exec sanity login`; read from the CLI config, `~/.config/sanity/config.json` or `$XDG_CONFIG_HOME/sanity/`).
  Never printed. Every run first prints the auth source and the user's project role (nothing else); `--apply` needs
  administrator or editor. Project and dataset from `.env.local`.

**Preparing the founder's Drive photos:** `pnpm proposals:prepare-photos <source> <out>`.
* **drive-final/ (CTO, 12 Dec): the first source.** The founder-approved product shots, read from any sub-folder,
  named `<prefix>[-black|-gold|-rose-gold|-silver]_<product|install|scene>_<nn>.jpg`; no colour suffix means no
  colour. Prefix → key (`DRIVE_FINAL_MAP`, exact match, anything else skipped): adjustable-shower-seating-stool →
  shower-stool, eva-non-slip-bathroom-slippers → slippers-one, fixture-screw-wall-plug → total-support-solution,
  flip-up-toilet-support-bar → folding-bar, l-shaped-shower-grab-bar → angled-grab-bar, post-shower-anti-slip-mat →
  anti-slip-mat-post-shower, raised-toilet-seat → raised-toilet-seat, shower-anti-slip-mat → anti-slip-mat-shower,
  soft-corner-guards → corner-safety, two-way-lock → two-way-lock, vertical-grab-bar-long / -short →
  long-/short-vertical-grab-bar.
* **Mapping (Drive files at the top level):** by file-name prefix (Folding_SupportBar → folding-bar, LShaped_GrabBar → angled-grab-bar,
  Post_Shower_Mat → anti-slip-mat-post-shower, Shower_Anti-Slip_Mat → anti-slip-mat-shower, Raised_Toilet_Seat →
  raised-toilet-seat, Shower_Stool → shower-stool, Reinforced_Fixture_Support → total-support-solution, Bathroom
  Slippers → slippers-one, Edge_Proofing → corner-safety, Drain_Clear → drainage-solution).
* **Skipped:** DNU*, IMG_*, *About*, and anything unmapped. Files in sub-folders (`from-catalogue/`, `from-proposal/`)
  are already named canonically.
* **Lead photo (CTO, 8 Dec):** within a component, kind and colour, the largest short side; source order
  (`drive-final/` → `from-catalogue/` → `from-proposal/` → the Drive files) only breaks ties. Numbering (_01 = lead) follows it, and
  `<out>/photos/.import-order` makes the import append in that order. The page applies the same rule itself.
* **Re-tags:** `RETAG` corrects a named file's kind: `from-catalogue/vertical-grab-bars_rose_gold_install_01` is a
  `scene` (a whole bathroom: stored, never a card photo).
* **Kind and colour:** "install"/"installed"/"fitted" in the name gives an install shot, otherwise product. A
  colour word in the name is kept.
* **Conversion:** HEIC is decoded with macOS `sips`. Every photo is re-encoded with sharp as JPEG with the long
  side ≤ 2000 px, and EXIF/GPS are dropped.
* **Drop and dedupe (CTO, 12 Dec):** `DROP` leaves out `vertical-grab-bar-short_product_01/02` (byte copies of the
  rose-gold shots). Byte-identical sources (SHA-256) import once across the run, the first in source order.
* **Fresh folder:** refuses a non-empty `<out>/photos/` (old files would be renumbered and fall outside the order).
* **Output:** `<out>/photos/` holds canonically named files. `<out>/contact-sheet.html` shows each file in import
  order as its A4 card crop (3:4) and phone card crop (16:9), both centred (a Studio focal point moves them), with its component, kind, colour, pixel size and import status, plus the skipped list.
* **Order:** the founder approves the sheet, then `pnpm proposals:import-photos <out>/photos` (dry run), then
  `--apply`.

**Colour on the views:** mason-api #58 sends `colour` (and per item `canonical`, `grabBar`) on the public view and
`colour` on the staff proposal; the web reads both.

## Gaps for the api lane (please pick up in docs/proposals.md)

The api-proposals lane (branch `feat/proposal-builder-phase2-api`) is building token issue/revoke, private PDF
upload and the Zoho note; items 1 and 5 below are the web's expectations of those contracts.

1. **Revoke a link**: `POST /:id/revoke` (ADMIN) that invalidates `shareToken` so the public view 404s. The web
   already shows a plain 404 for any API 404; nothing else changes here.
2. **Log every share**: today only the first `POST /:id/share` writes `SHARED`. Please accept an optional
   `{ channel: "native" | "download" | "copy" }` and record a `SHARED` event (with `meta.channel`) on repeat
   shares too; the web will send the channel once it is accepted.
3. **Public view rate limit**: the customer page fetches the view server-side, so every customer arrives from
   Vercel's egress IPs and shares the 60/min/IP bucket. Options: trust a server key header from the web (e.g.
   `X-Mason-Web-Key`) with its own higher limit, or key the limit on a forwarded client IP from the web only.
4. **Event cap**: heartbeats are 4/min, so the 500-events-per-proposal soft cap is about 2 hours of reading in
   total. Fine for Phase 2; raise or exclude `VIEWED` from the cap if needed.
5. Optional, not needed for Phase 2: private PDF upload (`pdfKey`; the PDF is made in the browser and shared
   directly) and a Zoho note on share.
6. **Live totals need a saved draft** (`POST /:id/price`), so every pricing round is two writes. A stateless
   `POST /internal/proposals/quote` would avoid draft churn; fine as-is.

**Phase 3 requests 7–10: done** in mason-api #56 (935fb3e, 27 Nov) and used by the web since this change:
staff price list with ETag/304 (7), `POST /:id/lost` (8), agent Accept at the computed price (9), and
`Idempotency-Key` on create/save/share/accept/lost (10). The stubs (Lost "not available yet", admin-only Accept)
are gone.

`proposalDate` (previous gap) is stored by the API on main; accepting `null` (the web sends it when the field
is cleared) is part of the api-proposals lane's task.

11. **Lost reasons (phone-first update, 1 Dec):** `went_elsewhere` and `no_response` — done: mason-api's
   `LOST_REASONS` accepts all seven on main (checked 8 Dec at #58).

**Phase 3 web follow-ups** (not blocking the dark merge): prune old `/_next/static` entries from the shell
cache after deploys (it only grows today; bump `VERSION` in `public/proposals-sw.js` to reset it); a second
open builder tab can re-create the offline database after the first tab signs out; a create lock across tabs is no
longer needed (the Idempotency-Key replays a create two tabs both sent).

## Before turning the flag on

The full, ticked go-live checklist (env, Sanity, price list, token checks, the one go-live step, rollback) is
[docs/proposals-go-live.md](proposals-go-live.md). Summary:

Publish the `proposalTemplate` v1 and the `componentLibrary` documents in Studio (the customer page 404s until
the template is published; the CMO still has 9 benefit lines to write), set `SANITY_API_READ_TOKEN` in Vercel
for staff preview, and resolve gap 3 (done on the api side: signed calls; see "Go-live hardening"). Offline use needs nothing more from the api (gaps 7–10 are merged).

## Tests

* **Against a real local mason-api** (`e2e/proposals/real-api.config.ts`, not in CI): the offline scenario end to
  end with no mock or stubs: offline build → local price → Show family → queued share + agent Accept → one sync,
  ACCEPTED with its payments case; offline Lost; ETag → 304; an unassigned agent's refusal; Idempotency-Key replay
  and reuse (422). Needs a mason-api checkout (`REAL_API_DIR`), a local migrated and seeded database
  (`REAL_API_DATABASE_URL`, localhost only) and the seed staff logins in `REAL_API_*_EMAIL/_PASSWORD`;
  `e2e/proposals/real-api-setup.mjs` adds a synthetic price list and two payments cases per run.

* `lib/proposals-endpoints.test.ts`: error-code copy and retry-later codes, Idempotency-Key per item/step (reused
  on retries, a lost create replayed with its first draft), price-list ETag/304 and the tablet copy.
* `lib/proposals.test.ts` (in `pnpm test`): names/order vs the catalogue, flag gating of route/nav/Studio/
  actions, ADMIN-only override, draft validation, item shape, override rules, seed refusal (incl. empty
  disclaimer), Sanity validators.
* `lib/proposals-phase2.test.ts`: document builder (quote B, variants, complimentary, CMO lines dropped,
  disclaimer fallback, no add-on), staff/public view parity, token pattern, viewer events (no cookies,
  text/plain), Do Not Track, heartbeat timing, PDF font-size restore, page/headers/source guards.
* `pnpm test:e2e:proposals`: Playwright against a synthetic mock API (`e2e/proposals/mock-api.mjs`) at
  iPad portrait/landscape, Galaxy Tab S4 and Pixel 7 viewports (Chromium), with the bundled approved copy
  (`PROPOSALS_CONTENT_SOURCE=seed`, ignored in production builds). Staff screen: flag-off 404, live totals, the
  items sent to the API, agent cannot see override, admin override with reason, 44 px touch targets and no
  sideways scroll. Customer page (`customer-page.spec.ts`): content, headers and title, complimentary/no-add-on,
  the longest proposal on 3 A4 pages, plain 404s, viewer events (clock-driven heartbeats, Do Not Track, no
  cookies), layout per device, Show family (full screen, nothing on top, wake lock), PDF smoke (offline, 3
  pages, filename, no name in the file), share fallback and native share.
* **Golden visual tests** (CTO, 9 Dec: the approved 7 Dec proposal replaces the 20 Nov reference). Fixture
  `GoldenDec7Example00000`: "Mrs Example", 7 December 2026, synthetic prices (₹13,999 / ₹16,999), Rose Gold, Long ×1,
  Short ×2, angled grab bar, anti-slip coating, add-on two-way lock + emergency key box.
  * `@golden-a4` (project `a4-golden`, 1280 px, DPR 1): A4 pages 1–3 (`golden-2026-12-07-a4-page{1,2,3}.png`): photo
    cards 120×160 portrait on the left.
  * `@golden-phone` (project `phone-golden`, iPhone 14 at DPR 1): pages 1–2 (`golden-2026-12-07-phone-page{1,2}.png`):
    photo on top at 16:9. The sticky choose bar and the dev-only Next badge are hidden for the shot (the bar is
    covered by `phone.spec.ts`).
  * **Photos:** the seed's two same-origin stand-ins are answered (`page.route`, test-only) with drawn synthetic
    grab-bar pictures in `e2e/proposals/fixtures/` — no company or customer photos, since this repo is public.
    Items without a photo keep their line icon, as in production.
  * The references are our own render of the approved layout (the 7 Dec proposal exists only as a design, not as a
    PDF rasterised here), checked by eye before saving. Limit: 1% of pixels, threshold 0.2. After an intended design
    change, regenerate with `--update-snapshots --project=a4-golden --project=phone-golden` and look at every PNG
    before committing.
* `lib/proposals-phase3.test.ts`: local pricing vs the shared fixture (api engine outputs), offline price and
  document, the queue (saves collapse, order, exactly-once, signal lost mid-sync, created draft never created
  twice, refusal stops until retry/discard), Lost rules, photo formats, service worker and bundle-route guards.
* `e2e/proposals/offline.spec.ts`: with the service worker on a dev server — go offline, reload (the page comes
  from the worker), build and price a proposal, Show family, PDF, share and accept queued, back online → create,
  price, share and accept each sent exactly once, nothing again after another online event and a reload, and no
  customer data in any worker cache; server re-pricing on sync with a notice; no price list → no price; online
  accept (share + accept → payments case); the API's accept refusal; Lost with confirmation; Lost endpoint
  missing; logout clears the queue and every cache.

* `lib/proposals-golive.test.ts`: signature vs mason-api's own vector, no secret in client code, trusted client
  IP, the per-IP window (refusal, reset, other IPs, hashed keys), fail-closed (store error, no KV on Vercel, no IP on Vercel), the Upstash pipeline, middleware
  (429 + Retry-After, `/p/` only, inactive with the flag off), the Zoho note chip.
* `e2e/proposals/golive.spec.ts`: the customer page's view call verified as signed by the mock (as mason-api
  verifies it) while browser events are unsigned and nothing about signing reaches the page; a "pending" Zoho
  note shows as a neutral chip with no error.
