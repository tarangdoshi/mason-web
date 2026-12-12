import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { componentSeeds, PHONE_HEADLINE_MAX, seedProblems, templateSeed, TRUST_CHIP_MAX } from "../content/proposals/seed";
import { chosenKey, chosenMessage } from "./proposals/chosen";
import { PROPOSAL_COMPONENT_KEYS } from "./proposals/components";
import { LOST_REASONS, lostProblem } from "./proposals/lost";

/* Phone-first update (CTO, 1 Dec): copy limits, trust chips, the customer's "Choose this option" (no self-accept),
   icon placeholders and the Lost picklist. Layout itself is covered by the Playwright phone projects. */

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("trust chips: the three approved phrases, each short enough for one row at 360 px", () => {
  assert.deepEqual(templateSeed.optionsPage.trustChips, ["Mason-trained technicians", "No renovation", "No hidden charges"]);
  for (const chip of templateSeed.optionsPage.trustChips ?? []) assert.ok(chip.length <= TRUST_CHIP_MAX);
  assert.deepEqual(seedProblems(componentSeeds, templateSeed), []);
});

test("phone copy limits: a phone headline over 40 characters or a fourth chip is refused", () => {
  const long = { ...templateSeed, optionsPage: { ...templateSeed.optionsPage, phoneTitle: "x".repeat(PHONE_HEADLINE_MAX + 1) } };
  assert.match(seedProblems(componentSeeds, long).join("\n"), /phoneTitle must be 1–40 characters/);
  const ok = { ...templateSeed, optionsPage: { ...templateSeed.optionsPage, phoneTitle: "x".repeat(PHONE_HEADLINE_MAX) } };
  assert.deepEqual(seedProblems(componentSeeds, ok), []);
  const placeholder = { ...templateSeed, optionsPage: { ...templateSeed.optionsPage, phoneTitle: "For {customerName}" } };
  assert.match(seedProblems(componentSeeds, placeholder).join("\n"), /phoneTitle cannot use placeholders/);
  assert.ok((templateSeed.optionsPage.phoneTitle ?? "").length <= PHONE_HEADLINE_MAX);
  const four = { ...templateSeed, optionsPage: { ...templateSeed.optionsPage, trustChips: ["a", "b", "c", "d"] } };
  assert.match(seedProblems(componentSeeds, four).join("\n"), /trustChips/);
});

test("Studio: phone title capped at 40, chips at 3 × 28 characters", () => {
  const schema = read("sanity/schemaTypes/proposals.ts");
  assert.match(schema, /name: "phoneTitle"[\s\S]*?rule\.max\(40\)/);
  assert.match(schema, /name: "trustChips"[\s\S]*?rule\.required\(\)\.max\(28\)[\s\S]*?rule\.max\(3\)/);
});

test("customer page: Choose this option only logs option_chosen and thanks the customer; no self-accept", () => {
  const page = read("app/p/[token]/customer-proposal.tsx");
  assert.match(page, /sendViewerEvent\(url, \{ type: "option_chosen", option \}\)/);
  assert.match(page, /if \(option === chosen\) return;/, "the current choice again sends nothing");
  assert.match(page, /\{chosen === option \? "✓ Chosen" : chosen \? "Switch to this option" : "Choose this option"\}/);
  assert.match(page, /aria-disabled=\{chosen === option \? true : undefined\}/);
  assert.match(page, /role="status" aria-live="polite" data-testid="chosen-confirmation"/);
  assert.equal(chosenMessage("Essential Package", "₹14,999"), "You've chosen the Essential Package, ₹14,999. Mason will call you to confirm the details and the installation date.");
  assert.equal(chosenKey("abc"), "mason-proposal-chosen:abc");
  assert.doesNotMatch(page, /accept\w*\s*\(|\/accept|import[^\n]*accept/i, "the customer page never accepts: staff confirm");
});

test("icon placeholders: every approved component has its own line icon, drawn in currentColor", () => {
  const icons = read("components/proposals/ComponentIcon.tsx");
  for (const key of PROPOSAL_COMPONENT_KEYS) assert.ok(icons.includes(`"${key}": (`), `icon for ${key}`);
  assert.match(icons, /stroke="currentColor"/);
});

test("Lost: the CTO's seven reasons; only Other needs a note", () => {
  assert.deepEqual(
    LOST_REASONS.map(({ key, label }) => `${key}=${label}`),
    ["price=Price", "timing=Timing", "family_decision=Family decision", "not_needed=Not needed", "went_elsewhere=Went elsewhere / did it themselves", "no_response=No response", "other=Other"]
  );
  assert.equal(lostProblem("went_elsewhere", ""), null);
  assert.equal(lostProblem("no_response", ""), null);
  assert.notEqual(lostProblem("other", ""), null);
});
