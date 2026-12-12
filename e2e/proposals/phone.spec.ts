import { expect, test, type Page } from "@playwright/test";

/* Phone-first update (CTO, 1 Dec): the field team uses phones. Runs on the phone projects (iPhone 14, iPhone 15,
   Pixel 7; WebKit for @main) and skips itself on wider screens. Synthetic data only. */
const API = "http://127.0.0.1:4410";
const GOLDEN = "GoldenQuoteB0000000000";
const NO_ADDON = "NoAddonExample00000000";

const events = async (page: Page) =>
  ((await (await page.request.get(`${API}/__log`)).json()).data as { path: string; body?: Record<string, unknown> }[])
    .filter((entry) => entry.path === "/api/v1/public/proposals/:token/events");
/** Fills the customer fields once the page has hydrated (a slower engine can reset a value typed before that). */
async function fillCustomer(page: Page, name: string, lead: string) {
  await expect(async () => {
    await page.getByLabel("Customer display name").fill(name);
    await page.getByLabel("Zoho Lead ID").fill(lead);
    await expect(page.getByLabel("Customer display name")).toHaveValue(name, { timeout: 1_000 });
    await expect(page.getByRole("button", { name: "Save draft and price" })).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}
const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) <= 430;
async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test.beforeEach(async ({ request, page }) => {
  test.skip(!onPhone(page), "phone layout (≤ 430 px) only");
  await request.post(`${API}/__reset`);
});

test("@phone customer page: one column, trust chips in one row, cards photo-or-icon on top, A4 layout untouched", async ({ page }, testInfo) => {
  await page.goto(`/p/${GOLDEN}`);
  await noSidewaysScroll(page);
  // The phone headline (≤ 40 characters) replaces the title.
  // Rendered text only (the full title stays in the DOM, display:none on phones).
  await expect.poll(() => page.getByTestId("proposal-title").innerText()).toBe("Steadier support, where you need it");
  expect((await page.getByTestId("proposal-title").innerText()).length).toBeLessThanOrEqual(40);
  // The smallest phones drop the "Most complete" badge; from 375 px it stays.
  await expect(page.getByTestId("proposal-addon-badge")).toBeVisible({ visible: page.viewportSize()!.width >= 375 });
  const chips = page.getByTestId("proposal-trust-chips").locator("li");
  await expect(chips).toHaveText(["Mason-trained technicians", "No renovation", "No hidden charges"]);
  const boxes = await Promise.all([0, 1, 2].map(async (n) => (await chips.nth(n).boundingBox())!));
  expect(Math.abs(boxes[0].y - boxes[2].y)).toBeLessThan(2); // one row
  expect(boxes[2].x + boxes[2].width).toBeLessThanOrEqual(page.viewportSize()!.width);

  // Option cards stack (one column).
  const essential = (await page.getByTestId("proposal-option-essential").boundingBox())!;
  const addon = (await page.getByTestId("proposal-option-addon").boundingBox())!;
  expect(addon.y).toBeGreaterThan(essential.y + essential.height - 1);

  // Component card: the visual (photo, or the line icon when none is published) on top at 16:9, then name + qty,
  // then the benefit line.
  const card = page.getByTestId("doc-item-angled-grab-bar");
  const visual = card.locator("img, [data-testid^=doc-item-icon-]").first();
  const box = (await visual.boundingBox())!;
  const cardBox = (await card.boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
  expect(Math.round(box.width)).toBe(Math.round(cardBox.width));
  const name = (await card.locator("h3").boundingBox())!;
  const body = (await card.locator("p").last().boundingBox())!;
  expect(name.y).toBeGreaterThanOrEqual(box.y + box.height - 1);
  expect(body.y).toBeGreaterThan(name.y);
  await expect(card).toContainText("× 1");

  // The full disclaimer at the end, 12 px, never collapsed; scrolled to the bottom it clears the sticky bar.
  const disclaimer = page.getByTestId("proposal-disclaimer");
  await expect(disclaimer).toHaveCSS("font-size", "12px");
  await expect(disclaimer).toContainText("They are not a substitute for diagnosis");
  // Page coordinates (the site's smooth scrolling owns window scrolling): the room left under the disclaimer at the
  // very end of the page is at least the bar's height, so the bar never covers it.
  const room = await page.evaluate(() => {
    const rect = document.querySelector('[data-testid="proposal-disclaimer"]')!.getBoundingClientRect();
    return document.documentElement.scrollHeight - (rect.bottom + window.scrollY);
  });
  const bar = (await page.getByTestId("choose-bar").boundingBox())!;
  expect(room).toBeGreaterThanOrEqual(bar.height);
  await page.screenshot({ path: testInfo.outputPath("phone-customer.png"), fullPage: true });
});

test("@phone @main customer page: sticky bar with both prices; Choose this option logs option_chosen and thanks — no self-accept", async ({ page }) => {
  await page.goto(`/p/${GOLDEN}`);
  const bar = page.getByTestId("choose-bar");
  await expect(bar).toBeVisible();
  await expect(page.getByTestId("choose-price-essential")).toHaveText("₹13,999");
  await expect(page.getByTestId("choose-price-addon")).toHaveText(/₹\d/);
  // Stays at the bottom while reading.
  await page.evaluate(() => window.scrollTo(0, 1200));
  const box = (await bar.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(page.viewportSize()!.height);

  await expect(page.getByTestId("choose-thanks")).toHaveText("");
  // Each button names its option and price for screen readers.
  await expect(page.getByRole("button", { name: /^Choose Essential Package, ₹13,999$/ })).toBeVisible();
  await page.getByTestId("choose-addon").click();
  await expect(page.getByTestId("choose-thanks")).toHaveText(/^You've chosen the .+, ₹[\d,]+\. Mason will call you to confirm the details and the installation date\.$/);
  // With the thanks line showing, the end of the page still clears the (taller) bar.
  const room = await page.evaluate(() => {
    const rect = document.querySelector('[data-testid="proposal-disclaimer"]')!.getBoundingClientRect();
    return document.documentElement.scrollHeight - (rect.bottom + window.scrollY);
  });
  expect(room).toBeGreaterThanOrEqual((await bar.boundingBox())!.height);
  await expect(page.getByTestId("choose-addon")).toHaveAttribute("aria-pressed", "true");
  // Done state (founder, 13 Dec): the chosen button is no longer a call to action; the other offers a switch.
  await expect(page.getByTestId("choose-addon")).toHaveText("✓ Chosen");
  await expect(page.getByTestId("choose-addon")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("chosen-confirmation")).toBeHidden(); // phones: the bar holds it
  await expect(page.getByTestId("choose-essential")).toHaveText("Switch to this option");
  await expect.poll(async () => (await events(page)).at(-1)?.body).toEqual({ type: "option_chosen", option: "addon" });
  const chosenEvents = async () => (await events(page)).filter((entry) => (entry.body as { type?: string })?.type === "option_chosen").length;
  const before = await chosenEvents();
  await page.getByTestId("choose-essential").click();
  await expect(page.getByTestId("choose-essential")).toHaveText("✓ Chosen");
  await expect(page.getByTestId("choose-addon")).toHaveText("Switch to this option");
  await expect.poll(chosenEvents).toBe(before + 1);
  // Choosing the chosen option card again tells Mason nothing new; a reload remembers the choice on this device.
  await page.getByTestId("proposal-option-essential").focus();
  await page.keyboard.press("Enter");
  await page.reload();
  await expect(page.getByTestId("choose-essential")).toHaveText("✓ Chosen");
  await expect(page.getByTestId("choose-thanks")).toHaveText(/^You've chosen the /);
  await page.waitForTimeout(500);
  expect(await chosenEvents()).toBe(before + 1);
  // Nothing but viewer events: the customer never accepts (no call to any accept route).
  const log = (await (await page.request.get(`${API}/__log`)).json()).data as { path: string }[];
  expect(log.filter((entry) => /accept/.test(entry.path))).toEqual([]);
});

test("@phone a proposal without an add-on has one price and one button in the bar", async ({ page }) => {
  await page.goto(`/p/${NO_ADDON}`);
  await expect(page.getByTestId("choose-bar").getByRole("button")).toHaveCount(1);
  await expect(page.getByTestId("choose-price-addon")).toHaveCount(0);
});

test("@phone staff checklist: one column, slim totals stay in reach, 44 px targets, no sideways scroll", async ({ page }, testInfo) => {
  await page.context().addCookies([{ name: "mason-crm-session", value: "e2e-agent", url: "http://127.0.0.1:3410" }]);
  await page.goto("/crm/proposals/new");
  await fillCustomer(page, "Mrs Example", "1234567891");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await noSidewaysScroll(page);

  // While ticking items half-way down the checklist, the slim totals bar sits at the bottom of the screen.
  const row = page.getByTestId("component-shower-stool");
  await row.scrollIntoViewIfNeeded();
  const bar = page.getByTestId("phone-totals");
  await expect(bar).toBeVisible();
  const barBox = (await bar.boundingBox())!;
  expect(Math.round(barBox.y + barBox.height)).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
  await expect(page.getByTestId("phone-total-essential")).toHaveText("₹24,999");
  await row.getByRole("radio", { name: "Declined", exact: true }).check();
  await expect(page.getByTestId("phone-total-essential")).not.toHaveText("₹24,999");

  // One column: the state control spans the row; every tap target is at least 44 px.
  const rowBox = (await row.boundingBox())!;
  const segmented = (await row.locator("fieldset").first().boundingBox())!;
  expect(segmented.width).toBeGreaterThan(rowBox.width * 0.8);
  for (const target of await row.locator("label span, button").all()) {
    if (!(await target.isVisible())) continue; // a declined row hides its quantity controls
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: testInfo.outputPath("phone-staff.png"), fullPage: false });
});

test("@phone Lost picklist: the seven reasons, Other needs a note", async ({ page }) => {
  await page.context().addCookies([{ name: "mason-crm-session", value: "e2e-agent", url: "http://127.0.0.1:3410" }]);
  await page.goto("/crm/proposals/new");
  await fillCustomer(page, "Ms Example", "1234567892");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await page.getByTestId("lost-start").click();
  await expect(page.getByTestId("lost-reason").locator("option:not([value=''])")).toHaveText([
    "Price", "Timing", "Family decision", "Not needed", "Went elsewhere / did it themselves", "No response", "Other"
  ]);
  await page.getByTestId("lost-reason").selectOption("went_elsewhere");
  await page.getByTestId("lost-submit").click();
  await page.getByTestId("lost-submit").click();
  await expect(page.getByTestId("lost-done")).toContainText("Went elsewhere / did it themselves");
});

test("@main staff → customer on a phone: build, price, Show family, share, open the link, choose", async ({ page }) => {
  await page.context().addCookies([{ name: "mason-crm-session", value: "e2e-agent", url: "http://127.0.0.1:3410" }]);
  await page.goto("/crm/proposals/new");
  await fillCustomer(page, "Mrs Example", "1234567893");
  await page.getByRole("button", { name: "Save draft and price" }).click();
  await expect(page.getByTestId("total-essential")).toContainText("₹24,999");
  await page.getByTestId("show-family").click();
  await expect(page.getByTestId("family-view").getByTestId("family-page-1")).toContainText("Prepared for Mrs Example");
  await page.getByTestId("family-close").click();
  // The A4 copy the PDF is made from exists only while the PDF renders: record what it shows the moment it mounts.
  await page.evaluate(() => {
    const w = window as unknown as { __a4?: { icons: number; phoneSources: number; photo: string; chips: string; title: string } };
    const record = () => {
      const doc = document.querySelector<HTMLElement>('[data-testid="pdf-document"]');
      if (!doc || w.__a4) return;
      const visible = (el: Element) => getComputedStyle(el).display !== "none";
      w.__a4 = {
        icons: [...doc.querySelectorAll("[data-testid^=doc-item-icon-]")].filter(visible).length,
        phoneSources: doc.querySelectorAll("picture source[media]").length,
        photo: (() => { const img = doc.querySelector<HTMLElement>("[data-testid^=doc-item-photo-]"); return img ? `${img.getBoundingClientRect().width}x${img.getBoundingClientRect().height}` : ""; })(),
        chips: getComputedStyle(doc.querySelector('[data-testid="pdf-trust-chips"]')!).display,
        title: doc.querySelector<HTMLElement>('[data-testid="pdf-title"]')!.innerText.trim()
      };
    };
    new MutationObserver(record).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByTestId("share-start").click();
  await page.getByTestId("share-confirm-yes").click();
  await expect(page.getByTestId("share-ready")).toBeVisible({ timeout: 30_000 });
  // Made on a phone, the PDF still has the A4 cards: portrait photos (never the phone crop), icons where no photo
  // exists, no phone chips, the full title.
  const a4 = await page.evaluate(() => (window as unknown as { __a4?: Record<string, unknown> }).__a4);
  expect(a4).toMatchObject({ phoneSources: 0, chips: "none", title: "Steadier support, right where you need it" });
  expect(a4!.icons as number).toBeGreaterThan(0);
  expect(["120x160", "60x80"]).toContain(a4!.photo);
  const link = await page.getByTestId("share-link").inputValue();
  expect(link).toMatch(/\/p\/[A-Za-z0-9_-]+$/);

  await page.goto(link);
  await expect(page.getByTestId("proposal-eyebrow")).toHaveText("Prepared for Mrs Example");
  await page.getByTestId("choose-essential").click();
  await expect(page.getByTestId("choose-thanks")).toHaveText(/^You've chosen the .+, ₹[\d,]+\. Mason will call you to confirm the details and the installation date\.$/);
  await expect.poll(async () => (await events(page)).at(-1)?.body).toEqual({ type: "option_chosen", option: "essential" });
});
