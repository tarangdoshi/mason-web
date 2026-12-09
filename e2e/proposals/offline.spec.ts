import { expect, test, type Page } from "@playwright/test";

/* Proposal Builder Phase 3: the staff screen with no signal (service worker, local pricing, queued sync),
   "Customer accepts" and "Lost". Synthetic data only. */
const API = "http://127.0.0.1:4410";

type LogEntry = { method: string; path: string; role?: string; body?: Record<string, unknown>; idempotencyKey?: string | null; ifNoneMatch?: string | null; status?: number; replayed?: boolean; lost?: boolean; inProgress?: boolean };
async function log(page: Page): Promise<LogEntry[]> {
  return (await (await page.request.get(`${API}/__log`)).json()).data;
}
const writes = async (page: Page) => (await log(page)).filter((entry) => entry.method !== "GET" && entry.path.startsWith("/api/v1/internal/proposals"));
const summary = async (page: Page) => (await writes(page)).map((entry) => `${entry.method} ${entry.path.replace(/[0-9a-f-]{36}/, ":id")}`);
async function signIn(page: Page, role: "admin" | "agent") {
  await page.context().addCookies([{ name: "mason-crm-session", value: `e2e-${role}`, url: "http://127.0.0.1:3410" }]);
}
/** The grab-bar colour picker (one choice for the proposal; "To be chosen" = none). */
async function pickColour(page: Page, label: "Black" | "Gold" | "Rose Gold" | "Silver" | "To be chosen") {
  // A DOM click: on the iPad portrait layout the CRM's sticky header sits over the panel after Playwright's own
  // scroll, and the site's smooth scrolling keeps it moving. The radio's change handler runs the same either way.
  const radio = page.getByTestId("colour-panel").getByRole("radio", { name: label, exact: true });
  await radio.dispatchEvent("click");
  await expect(radio).toBeChecked();
}
const mock = (page: Page, path: string, data?: unknown) => page.request.post(`${API}${path}`, data === undefined ? undefined : { data });

/** Opens the builder and waits until the service worker controls it and holds the offline copy. */
async function openControlled(page: Page) {
  await page.goto("/crm/proposals/new");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/crm/proposals/offline-bundle"))), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/crm/proposals/new")))).toBe(true);
}

test.beforeEach(async ({ request }) => { await request.post(`${API}/__reset`); });
test.afterEach(async ({ context }) => { await context.setOffline(false); });

test("offline: build → price → Show family → PDF → share and accept queued; back online syncs once, no duplicates", async ({ page, context }, testInfo) => {
  test.setTimeout(180_000);
  await signIn(page, "admin");
  await openControlled(page);
  // The precache put the website's bundled photo (a same-origin fallbackSrc path, fetched with no "image"
  // destination) in the service worker's own cache, not only the browser's HTTP cache, which may evict it.
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/images/packages/goa-essential-after.jpg"))), { message: "website photo in the SW cache", timeout: 30_000 }).toBe(true);

  await context.setOffline(true);
  // The page itself comes from the service worker with no signal.
  await page.reload();
  await expect(page.getByLabel("Customer display name")).toBeVisible();
  await page.getByLabel("Customer display name").fill("Mrs Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567890");
  await page.getByRole("button", { name: "Save draft and price" }).click();

  // Live pricing on the tablet: same totals the API gives for this draft (₹24,999 with the synthetic list).
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await expect(page.locator('[data-status="offline"]')).toContainText("No signal: priced on this tablet");
  const badge = page.getByTestId("sync-badge");
  await expect(badge).toHaveText("Waiting for signal: 1 item");
  await page.getByTestId("component-two-way-lock").getByRole("radio", { name: "Add-on", exact: true }).check();
  await expect(page.getByTestId("total-addon")).toContainText("₹24,999");
  await expect(page.getByTestId("total-essential")).toContainText("₹23,999");
  await expect(badge).toHaveText("Waiting for signal: 1 item"); // edits replace the queued save

  // Show family, from the tablet's copy of the template.
  await page.getByTestId("show-family").click();
  const family = page.getByTestId("family-view");
  await expect(family.getByTestId("family-page-1")).toContainText("Prepared for Mrs Example");
  // Photos offline: the library photo and the website's bundled photo (a same-origin fallbackSrc path) both load.
  for (const key of ["angled-grab-bar", "long-vertical-grab-bar"]) {
    const photo = family.getByTestId(`doc-item-photo-${key}`);
    await expect(photo).toBeVisible();
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { message: `${key} photo offline` }).toBe(true);
  }
  await page.getByTestId("family-close").click();

  // The PDF, made on the tablet.
  const [pdf] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-pdf").click()]);
  expect(pdf.suggestedFilename()).toMatch(/^Mason-Proposal-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdfPath = testInfo.outputPath("offline.pdf");
  await pdf.saveAs(pdfPath);
  expect((await import("node:fs")).readFileSync(pdfPath).subarray(0, 5).toString()).toBe("%PDF-");

  // Accept needs the grab-bar colour (refused before anything is queued); the colour alone is queued.
  // (A colour chosen after sharing, which makes a new PDF, is covered online below.)
  await page.getByTestId("accept-addon").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-error")).toHaveText("Choose the grab-bar colour before accepting this option.");
  await page.getByRole("button", { name: "Cancel" }).click();
  await pickColour(page, "Gold");
  await expect(page.getByTestId("colour-line")).toHaveText("Colour: Gold");
  await expect(badge).toHaveText("Waiting for signal: 2 items");

  // Share: queued; the PDF is ready now, the link follows once the share syncs.
  await page.getByTestId("share-start").click();
  await page.getByTestId("share-confirm-yes").click();
  await expect(page.getByTestId("share-link-pending")).toBeVisible({ timeout: 30_000 });
  await expect(badge).toHaveText("Waiting for signal: 3 items");

  // Customer accepts Essential + Add-on: queued too.
  await page.getByTestId("accept-addon").click();
  await expect(page.getByTestId("accept-confirm")).toContainText("₹24,999");
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-done")).toBeVisible();
  await expect(badge).toHaveText("Waiting for signal: 4 items");
  expect(await writes(page)).toEqual([]); // nothing reached the API while offline

  // Back online: everything syncs, in order, once.
  await context.setOffline(false);
  await expect(badge).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByTestId("share-link")).toHaveValue(/\/p\/[A-Za-z0-9_-]{22}$/);
  await expect(page.getByTestId("open-payments-case")).toHaveAttribute("href", /^\/crm\/payments\/[0-9a-f-]{36}$/);
  const expected = ["POST /api/v1/internal/proposals", "POST /api/v1/internal/proposals/:id/price", "PATCH /api/v1/internal/proposals/:id", "POST /api/v1/internal/proposals/:id/share", "POST /api/v1/internal/proposals/:id/accept"];
  expect(await summary(page)).toEqual(expected);
  expect((await writes(page))[2].body).toEqual({ colour: "gold" });
  const created = (await writes(page))[0];
  expect(created.body).toMatchObject({ zohoLeadId: "1234567890", displayName: "Mrs Example" });
  expect((created.body as { items: { component: string; tier: string }[] }).items.find((item) => item.component === "two-way-lock")?.tier).toBe("addon");

  // Another online event and a reload send nothing again.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(2_000);
  await page.reload();
  await page.waitForTimeout(2_000);
  expect(await summary(page)).toEqual(expected);

  // The service worker caches hold no customer data (the builder page was cached before anything was typed).
  const leaked = await page.evaluate(async () => {
    const found: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        if (/zohoLeadId|\/p\//.test(request.url)) found.push(request.url);
        const response = await cache.match(request);
        const type = response?.headers.get("content-type") ?? "";
        if (/text|json|javascript/.test(type) && /Mrs Example|1234567890/.test(await response!.text())) found.push(request.url);
      }
    }
    return found;
  });
  expect(leaked).toEqual([]);
});

test("offline: the server re-prices on sync; a queued share waits until staff have checked the new price", async ({ page, context }) => {
  test.setTimeout(150_000);
  await signIn(page, "agent");
  await openControlled(page);
  await context.setOffline(true);
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567891");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await page.getByTestId("share-start").click();
  await page.getByTestId("share-confirm-yes").click();
  await expect(page.getByTestId("share-link-pending")).toBeVisible({ timeout: 30_000 });
  await mock(page, "/__price-delta", { paise: 10_000 }); // ₹100 a unit more on the server: 19 units → ₹26,650 → ₹26,999
  await context.setOffline(false);
  const badge = page.getByTestId("sync-badge");
  await expect(badge).toContainText("priced this proposal differently", { timeout: 45_000 });
  await expect(page.getByTestId("total-essential")).toContainText("₹26,999");
  await expect(page.getByTestId("sync-notice")).toContainText("re-priced");
  expect((await summary(page)).filter((line) => line.endsWith("/share"))).toEqual([]); // not shared at a price the family did not see
  await badge.getByRole("button", { name: "Try again" }).click();
  await expect(badge).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByTestId("share-link")).toHaveValue(/\/p\/[A-Za-z0-9_-]{22}$/);
  expect((await summary(page)).filter((line) => line.endsWith("/share"))).toHaveLength(1);
  expect((await summary(page)).filter((line) => line === "POST /api/v1/internal/proposals")).toHaveLength(1);
});

test("offline: back online, edits price on the server again (a PATCH of the synced draft, never a second create)", async ({ page, context }) => {
  test.setTimeout(120_000);
  await signIn(page, "agent");
  await openControlled(page);
  await context.setOffline(true);
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567898");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await context.setOffline(false);
  await expect(page.getByTestId("sync-badge")).toHaveCount(0, { timeout: 45_000 });
  await page.getByRole("button", { name: "More bathrooms" }).click();
  await expect.poll(async () => (await summary(page)).filter((line) => line === "PATCH /api/v1/internal/proposals/:id").length).toBe(1);
  expect((await summary(page)).filter((line) => line === "POST /api/v1/internal/proposals")).toHaveLength(1);
});

test("offline: without the price list on the tablet, no price is guessed, but the draft is kept", async ({ page, context }) => {
  test.setTimeout(120_000);
  await mock(page, "/__no-price-list");
  await signIn(page, "agent");
  await openControlled(page);
  await context.setOffline(true);
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567892");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("price-retry")).toContainText("Offline pricing needs the price list");
  await expect(page.getByTestId("price-retry")).toContainText("The draft is saved on this tablet.");
  await expect(page.getByTestId("total-essential")).toContainText("—");
  await expect(page.getByTestId("show-family")).toBeDisabled();
  // The draft itself is kept and synced; the server prices it once the signal is back.
  await expect(page.getByTestId("sync-badge")).toHaveText("Waiting for signal: 1 item");
  await context.setOffline(false);
  await expect(page.getByTestId("sync-badge")).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
});

test("accept online (admin): confirm, share + accept, then the payments case opens", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Mrs Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567893");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await expect(page.getByTestId("accept-panel")).toHaveCount(0); // only after Show family
  await page.getByTestId("show-family").click();
  await page.getByTestId("family-close").click();
  await expect(page.getByTestId("accept-addon")).toHaveCount(0); // no add-ons, one option
  await pickColour(page, "Silver");
  await page.getByTestId("accept-essential").click();
  await expect(page.getByTestId("accept-confirm")).toContainText("This also shares the proposal");
  await page.getByTestId("accept-confirm-yes").click();
  await page.waitForURL(/\/crm\/payments\/[0-9a-f-]{36}$/);
  const lines = await summary(page);
  expect(lines.slice(-2)).toEqual(["POST /api/v1/internal/proposals/:id/share", "POST /api/v1/internal/proposals/:id/accept"]);
  expect((await writes(page)).at(-1)?.body).toEqual({ option: "essential" });
});

/** A priced draft on the online builder, with the family shown (so Accept is offered). */
async function pricedAndShown(page: Page, lead: string) {
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill(lead);
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await page.getByTestId("show-family").click();
  await page.getByTestId("family-close").click();
  await pickColour(page, "Black");
  await expect.poll(async () => (await writes(page)).some((entry) => entry.method === "PATCH" && JSON.stringify(entry.body) === '{"colour":"black"}')).toBe(true);
}

test("colour: optional to share, required to accept; chosen after sharing it is a colour-only save (no re-price, link kept)", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Mrs Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567801");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await expect(page.getByTestId("colour-line")).toHaveText("Colour: to be chosen");
  // Share with no colour: the customer page says so on the grab-bar cards.
  await page.getByTestId("share-start").click();
  await page.getByTestId("share-confirm-yes").click();
  await expect(page.getByTestId("share-ready")).toBeVisible({ timeout: 30_000 });
  const link = await page.getByTestId("share-link").inputValue();
  const token = link.split("/p/")[1];
  const before = (await writes(page)).length;
  // Accept is refused here before anything is sent.
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-error")).toHaveText("Choose the grab-bar colour before accepting this option.");
  expect((await writes(page)).length).toBe(before);
  await page.getByRole("button", { name: "Cancel" }).click();
  // The colour on the shared proposal: one PATCH {colour}, no price call; the customer page shows it.
  await pickColour(page, "Rose Gold");
  await expect.poll(async () => (await summary(page)).slice(before)).toEqual(["PATCH /api/v1/internal/proposals/:id"]);
  expect((await writes(page)).at(-1)).toMatchObject({ body: { colour: "rose_gold" } });
  expect((await writes(page)).at(-1)?.idempotencyKey).toMatch(/:colour$/);
  // The PDF made at the share said "to be chosen": its panel closes, and sharing again makes a new one, same link.
  await expect(page.getByTestId("share-ready")).toHaveCount(0);
  await page.getByTestId("share-start").click();
  await expect(page.getByTestId("share-ready")).toBeVisible({ timeout: 30_000 });
  expect(await page.getByTestId("share-link").inputValue()).toBe(link);
  const customer = await page.context().newPage();
  await customer.goto(`/p/${token}`);
  await expect(customer.getByTestId("doc-item-long-vertical-grab-bar")).toContainText("Colour: Rose Gold.");
  await customer.close();
  // Accept now goes through.
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await page.waitForURL(/\/crm\/payments\/[0-9a-f-]{36}$/);
  expect((await summary(page)).at(-1)).toBe("POST /api/v1/internal/proposals/:id/accept");
});

test("colour: the API's 422 COLOUR_REQUIRED reads as the same message", async ({ page }) => {
  // A missing colour is normally caught on the tablet; the API's own refusal (e.g. another device cleared the colour
  // meanwhile) shows the same words.
  await signIn(page, "admin");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Mrs Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567802");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await page.getByTestId("show-family").click();
  await page.getByTestId("family-close").click();
  await pickColour(page, "Gold");
  await expect.poll(async () => (await writes(page)).some((entry) => entry.method === "PATCH" && JSON.stringify(entry.body) === '{"colour":"gold"}')).toBe(true);
  // Another device clears it on the server.
  const id = (await writes(page)).find((entry) => entry.method === "PATCH")!.path.split("/").at(-1)!;
  await page.request.patch(`${API}/api/v1/internal/proposals/${id}`, { headers: { authorization: "Bearer e2e-admin" }, data: { colour: null } });
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-error")).toHaveText("Choose the grab-bar colour before accepting this option.");
});

test("colour: picked while the first save is still running, it is sent once that save returns (never lost)", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Mrs Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567803");
  await page.request.post(`${API}/__slow-next`, { data: { route: "create", ms: 4000 } });
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.locator('[data-status="pricing"]')).toBeVisible();
  await pickColour(page, "Silver"); // during the create, which carries no colour
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999", { timeout: 20_000 });
  await expect.poll(async () => (await writes(page)).find((entry) => entry.method === "PATCH" && JSON.stringify(entry.body) === '{"colour":"silver"}')).toBeTruthy();
  const created = (await writes(page)).find((entry) => entry.method === "POST" && entry.path === "/api/v1/internal/proposals");
  expect((created?.body as { colour?: string | null }).colour ?? null).toBeNull();
  await expect(page.getByTestId("colour-line")).toHaveText("Colour: Silver");
});

test("accept: an agent on their own lead at the computed price accepts (gap 9), each write with its own key", async ({ page }) => {
  await signIn(page, "agent");
  await pricedAndShown(page, "1234567894");
  await expect(page.getByTestId("accept-blocked")).toHaveCount(0);
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await page.waitForURL(/\/crm\/payments\/[0-9a-f-]{36}$/);
  const last = (await writes(page)).slice(-2);
  expect(last.map((entry) => entry.path.replace(/[0-9a-f-]{36}/, ":id"))).toEqual(["/api/v1/internal/proposals/:id/share", "/api/v1/internal/proposals/:id/accept"]);
  expect(last[0].idempotencyKey).toMatch(/^w-[0-9a-f-]{36}\.v0:share$/);
  expect(last[1].idempotencyKey).toMatch(/^w-[0-9a-f-]{36}\.v0:accept$/);
  const create = (await writes(page)).find((entry) => entry.method === "POST" && entry.path === "/api/v1/internal/proposals");
  expect(create?.idempotencyKey).toMatch(/^w-[0-9a-f-]{36}\.v0:create$/);
});

test("accept: an agent not assigned to the lead is told to ask Tarang or Pranay", async ({ page }) => {
  await mock(page, "/__agent-unassigned");
  await signIn(page, "agent");
  await pricedAndShown(page, "1234567898");
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-error")).toHaveText("Ask Tarang or Pranay to approve.");
  await expect(page).toHaveURL(/\/crm\/proposals\/new/);
});

test("accept: the collection guard asks for an admin", async ({ page }) => {
  await mock(page, "/__collection-guard");
  await signIn(page, "admin");
  await pricedAndShown(page, "1234567899");
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-error")).toHaveText("An earlier proposal has a payment; ask an admin.");
});

test("lost: reason picklist, note required for Other, confirmation, then closed", async ({ page }) => {
  await signIn(page, "agent");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Ms Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567895");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await page.getByTestId("lost-start").click();
  const submit = page.getByTestId("lost-submit");
  await expect(submit).toBeDisabled();
  await page.getByTestId("lost-reason").selectOption("other");
  await expect(submit).toBeDisabled();
  await page.getByTestId("lost-note").fill("Moving city next month");
  await submit.click();
  await expect(page.getByTestId("lost-confirm")).toBeVisible();
  await submit.click();
  await expect(page.getByTestId("lost-done")).toContainText("Reason: Other. Moving city next month");
  expect((await writes(page)).at(-1)).toMatchObject({ method: "POST", body: { reason: "other", note: "Moving city next month" } });
  await expect(page.getByTestId("share-start")).toBeDisabled();
  await expect(page.locator('section[aria-labelledby="proposal-customer"]')).toHaveAttribute("inert", "");
});

test("price list: the tablet sends its ETag, a 304 keeps its copy, and offline pricing still works from it", async ({ page, context }) => {
  test.setTimeout(120_000);
  await signIn(page, "agent");
  await openControlled(page);
  // The tablet keeps the list with its ETag (IndexedDB)…
  const etag = await page.evaluate(() => new Promise<string | null>((resolve) => {
    const tick = () => {
      const open = indexedDB.open("mason-proposals-offline");
      open.onsuccess = () => {
        const get = open.result.transaction("kv").objectStore("kv").get("price-list");
        get.onsuccess = () => { open.result.close(); if (get.result?.etag) resolve(get.result.etag); else setTimeout(tick, 200); };
        get.onerror = () => setTimeout(tick, 200);
      };
      open.onerror = () => setTimeout(tick, 200);
    };
    tick();
  }));
  expect(etag).toMatch(/^"pl-[0-9a-f]{24}"$/);
  const reads = async () => (await log(page)).filter((entry) => entry.path === "/api/v1/internal/proposals/price-list");
  expect((await reads())[0]).toMatchObject({ ifNoneMatch: null, status: 200 }); // the first read has nothing to send
  // …and sends it next time: mason-api answers 304 and nothing is downloaded again.
  await page.reload();
  await expect.poll(async () => (await reads()).at(-1)?.status).toBe(304);
  expect((await reads()).at(-1)?.ifNoneMatch).toBe(etag);
  // The service worker's bundle copy is now the 304 one (no list): wait for it, so offline uses it.
  await expect.poll(() => page.evaluate(async () => {
    const cached = await caches.match("/crm/proposals/offline-bundle");
    return cached ? (await cached.json()).priceListStatus : null;
  })).toBe("unchanged");
  // The service worker now holds the 304 bundle (no list in it): offline prices come from the tablet's copy.
  await context.setOffline(true);
  await page.reload();
  await page.getByLabel("Customer display name").fill("Mx Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567801");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await expect(page.locator('[data-status="offline"]')).toContainText("No signal: priced on this tablet");
});

test("idempotency: a create whose answer was lost is replayed with the same key, never created twice", async ({ page }) => {
  await mock(page, "/__lose-next", { route: "create" });
  await signIn(page, "agent");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Ms Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567802");
  const save = page.getByRole("button", { name: "Save draft and price" });
  await save.click();
  // The connection dropped after the server created it: no id came back, so staff simply try again.
  await expect(page.locator('[data-status="error"]')).toBeVisible();
  await save.click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  const creates = (await writes(page)).filter((entry) => entry.method === "POST" && entry.path === "/api/v1/internal/proposals");
  expect(creates).toHaveLength(2);
  expect(creates[0].lost).toBe(true);
  expect(creates[1].replayed).toBe(true);
  expect(creates[1].idempotencyKey).toBe(creates[0].idempotencyKey);
});

test("idempotency: 409 IDEMPOTENCY_IN_PROGRESS keeps a queued share waiting, then it goes with the same key", async ({ page, context }) => {
  test.setTimeout(150_000);
  await signIn(page, "admin");
  await openControlled(page);
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567803");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await context.setOffline(true);
  await page.getByTestId("share-start").click();
  await page.getByTestId("share-confirm-yes").click();
  await expect(page.getByTestId("sync-badge")).toHaveText("Waiting for signal: 1 item");
  await mock(page, "/__in-progress-next", { route: "share" });
  await context.setOffline(false);
  await expect.poll(async () => (await writes(page)).filter((entry) => entry.path.endsWith("/share")).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId("sync-badge")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("share-error")).toHaveCount(0);
  const shares = (await writes(page)).filter((entry) => entry.path.endsWith("/share"));
  expect(shares.length).toBe(2);
  expect(shares[0].inProgress).toBe(true);
  expect(shares[1].idempotencyKey).toBe(shares[0].idempotencyKey);
});

test("logout clears the offline data: queue, open proposal and every proposals cache", async ({ page, context }) => {
  await signIn(page, "agent");
  await openControlled(page);
  await context.setOffline(true);
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill("1234567897");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("sync-badge")).toHaveText("Waiting for signal: 1 item");
  await context.setOffline(false);
  await expect(page.getByTestId("sync-badge")).toHaveCount(0, { timeout: 45_000 });
  const signOut = page.getByRole("button", { name: "Sign out" });
  await signOut.evaluate((button: HTMLButtonElement) => button.click()); // the sidebar may be collapsed on small screens
  await page.waitForURL(/\/crm\/login/);
  const left = await page.evaluate(async () => ({
    caches: (await caches.keys()).filter((name) => name.startsWith("mason-proposals-")),
    databases: (await indexedDB.databases()).map((db) => db.name).filter((name) => name === "mason-proposals-offline")
  }));
  expect(left).toEqual({ caches: [], databases: [] });
});
