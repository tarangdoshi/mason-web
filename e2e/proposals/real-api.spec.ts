import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/* Go-live item 5: the offline scenario end to end against a real local mason-api (#56), no mock and no stubs.
   Synthetic customers and lead ids only (e2e/proposals/real-api-setup.mjs). See real-api.config.ts. */

const API = "http://127.0.0.1:4420";
// Written by real-api-setup.mjs when the servers start (after this file is loaded): read on first use.
const leads = () => (JSON.parse(readFileSync(path.resolve(__dirname, "../../test-results/real-api-run.json"), "utf8")) as {
  leads: { assigned: string; unassigned: string; lost: string; replay: string };
}).leads;
const login = (prefix: string) => ({ email: process.env[`${prefix}_EMAIL`] ?? "", password: process.env[`${prefix}_PASSWORD`] ?? "" });
const tokens: Record<string, string> = {};

async function token(request: APIRequestContext, who: "REAL_API_ADMIN" | "REAL_API_AGENT" | "REAL_API_OTHER_AGENT") {
  if (tokens[who]) return tokens[who];
  const response = await request.post(`${API}/api/v1/internal/auth/login`, { data: login(who) });
  expect(response.status(), `${who} login (set ${who}_EMAIL / _PASSWORD from mason-api src/seed.ts)`).toBe(200);
  tokens[who] = (await response.json()).data.token;
  return tokens[who];
}
async function signIn(page: Page, who: "REAL_API_ADMIN" | "REAL_API_AGENT") {
  await page.context().addCookies([{ name: "mason-crm-session", value: await token(page.request, who), url: "http://127.0.0.1:3420" }]);
}
async function proposalsFor(request: APIRequestContext, lead: string, who: "REAL_API_ADMIN" | "REAL_API_AGENT" = "REAL_API_ADMIN") {
  const response = await request.get(`${API}/api/v1/internal/proposals?zohoLeadId=${lead}`, { headers: { authorization: `Bearer ${await token(request, who)}` } });
  expect(response.status()).toBe(200);
  return (await response.json()).data as { id: string; status: string; colour?: string | null }[];
}

async function openControlled(page: Page) {
  await page.goto("/crm/proposals/new");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/crm/proposals/offline-bundle"))), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/crm/proposals/new"))), { timeout: 60_000 }).toBe(true);
}

test.afterEach(async ({ context }) => { await context.setOffline(false); });

test("real api: the staff price list comes with an ETag and a repeat read is a 304 (bundle 'unchanged')", async ({ page }) => {
  await signIn(page, "REAL_API_AGENT");
  await page.goto("/crm/login"); // any page, for the cookie
  const first = await (await page.request.get("/crm/proposals/offline-bundle")).json();
  expect(first.priceListStatus).toBe("fresh");
  expect(first.priceList.version).toMatch(/\S/);
  expect(first.priceListEtag).toMatch(/^"pl-[0-9a-f]{24}"$/);
  const again = await (await page.request.get("/crm/proposals/offline-bundle", { headers: { "x-price-list-etag": first.priceListEtag } })).json();
  expect(again.priceListStatus).toBe("unchanged");
  expect(again.priceList).toBeNull();
});

test("real api: offline build → price → Show family → share + accept (agent, own lead) queued; back online it syncs once", async ({ page, context }) => {
  await signIn(page, "REAL_API_AGENT");
  await openControlled(page);
  await context.setOffline(true);
  await page.reload();
  await page.getByLabel("Customer display name").fill("Mrs Example");
  await page.getByLabel("Zoho Lead ID").fill(leads().assigned);
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹23,999");
  await expect(page.locator('[data-status="offline"]')).toContainText("No signal: priced on this tablet");
  await page.getByTestId("show-family").click();
  await expect(page.getByTestId("family-view").getByTestId("family-page-1")).toContainText("Prepared for Mrs Example");
  await page.getByTestId("family-close").click();
  await expect(page.getByTestId("accept-blocked")).toHaveCount(0);
  await page.getByTestId("colour-panel").getByRole("radio", { name: "Gold", exact: true }).check(); // Accept needs the grab-bar colour (mason-api #58)
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("sync-badge")).toHaveText("Waiting for signal: 4 items"); // save, colour, share, accept

  await context.setOffline(false);
  await expect(page.getByTestId("sync-badge")).toHaveCount(0, { timeout: 90_000 });
  await expect(page.getByTestId("open-payments-case")).toBeVisible();
  const rows = await proposalsFor(page.request, leads().assigned);
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("ACCEPTED");
  expect(rows[0].colour).toBe("gold");
});

test("real api: Lost made offline syncs to the real endpoint", async ({ page, context }) => {
  await signIn(page, "REAL_API_AGENT");
  await openControlled(page);
  await context.setOffline(true);
  await page.getByLabel("Customer display name").fill("Ms Example");
  await page.getByLabel("Zoho Lead ID").fill(leads().lost);
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹23,999");
  await page.getByTestId("lost-start").click();
  await page.getByTestId("lost-reason").selectOption("other");
  await page.getByTestId("lost-note").fill("Moving city next month");
  await page.getByTestId("lost-submit").click();
  await page.getByTestId("lost-submit").click();
  await expect(page.getByTestId("sync-badge")).toHaveText("Waiting for signal: 2 items");
  await context.setOffline(false);
  await expect(page.getByTestId("sync-badge")).toHaveCount(0, { timeout: 90_000 });
  await expect(page.getByTestId("lost-done")).toContainText("Moving city next month");
  const rows = await proposalsFor(page.request, leads().lost);
  expect(rows.map((row) => row.status)).toEqual(["LOST"]);
});

test("real api: an agent whose lead's case is someone else's is told to ask Tarang or Pranay", async ({ page }) => {
  await signIn(page, "REAL_API_AGENT");
  await page.goto("/crm/proposals/new");
  await page.getByLabel("Customer display name").fill("Mr Example");
  await page.getByLabel("Zoho Lead ID").fill(leads().unassigned);
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹23,999");
  await page.getByTestId("show-family").click();
  await page.getByTestId("family-close").click();
  await page.getByTestId("colour-panel").getByRole("radio", { name: "Gold", exact: true }).check(); // Accept needs the grab-bar colour (mason-api #58)
  await page.getByTestId("accept-essential").click();
  await page.getByTestId("accept-confirm-yes").click();
  await expect(page.getByTestId("accept-error")).toHaveText("Ask Tarang or Pranay to approve.");
  expect((await proposalsFor(page.request, leads().unassigned)).map((row) => row.status)).toEqual(["SHARED"]);
});

test("real api: the same Idempotency-Key replays the create (the contract the queue relies on)", async ({ request }) => {
  const headers = { authorization: `Bearer ${await token(request, "REAL_API_AGENT")}`, "idempotency-key": `w-${crypto.randomUUID()}.v0:create` };
  const body = { zohoLeadId: leads().replay, displayName: "Mx Example", rooms: 1, items: [{ component: "anti-slip-coating", state: "recommended", tier: "essential", qty: 1, variant: null, complimentary: false }] };
  const first = await request.post(`${API}/api/v1/internal/proposals`, { headers, data: body });
  expect(first.ok()).toBe(true);
  const second = await request.post(`${API}/api/v1/internal/proposals`, { headers, data: body });
  expect(second.status()).toBe(first.status());
  expect(second.headers()["idempotent-replayed"]).toBe("true");
  expect((await second.json()).data.id).toBe((await first.json()).data.id);
  const reused = await request.post(`${API}/api/v1/internal/proposals`, { headers, data: { ...body, displayName: "Someone Else" } });
  expect(reused.status()).toBe(422);
  expect((await reused.json()).code).toBe("IDEMPOTENCY_KEY_REUSED");
  expect(await proposalsFor(request, leads().replay)).toHaveLength(1);
});
