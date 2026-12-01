// Fixtures for the real-api run (e2e/proposals/real-api.config.ts): a LOCAL mason-api database only. Adds a synthetic
// price list (every component ₹1,000 a unit, as the mock) and, per run, two Zoho-origin payments cases with made-up
// lead ids (city verified as Goa, as Accept requires), so Accept never needs Zoho: one assigned to the seed agent asha@, one to rohan@ (asha is not assigned).
// Writes the run's lead ids to test-results/real-api-run.json. Refuses anything but a localhost database.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { PROPOSAL_COMPONENT_KEYS } from "../../lib/proposals/components.ts";

const url = process.env.REAL_API_DATABASE_URL ?? "";
const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error("REAL_API_DATABASE_URL must point at a local database.");
  process.exit(1);
}
const psql = (sql) => execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-Atq"], { input: sql, encoding: "utf8" }).trim();
const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

const entries = [
  ...PROPOSAL_COMPONENT_KEYS.map((component) => ({ component, variant: null, unitPaise: 100_000 })),
  { component: "angled-grab-bar", variant: "Left hand", unitPaise: 100_000 },
  { component: "vertical-grab-bars", variant: "Short", unitPaise: 100_000 },
  { component: "vertical-grab-bars", variant: "Long", unitPaise: 100_000 }
];
psql(`INSERT INTO "ProposalPriceList" (id, version, entries, "fetchedAt") VALUES (${quote(randomUUID())}, 'e2e-synthetic-01', ${quote(JSON.stringify(entries))}::jsonb, now())
  ON CONFLICT (version) DO UPDATE SET entries = EXCLUDED.entries, "fetchedAt" = now();`);

const staffId = (email) => psql(`SELECT id FROM "StaffUser" WHERE email = ${quote(email)};`);
const admin = staffId("admin@masoncompany.in");
const asha = staffId("asha@masoncompany.in");
const rohan = staffId("rohan@masoncompany.in");
if (!admin || !asha || !rohan) {
  console.error("Seed the database first (mason-api: pnpm seed).");
  process.exit(1);
}

const base = `9${String(Date.now()).slice(-9)}`;
const leads = { assigned: `${base}1`, unassigned: `${base}2`, lost: `${base}3`, replay: `${base}4` };
const kase = (lead, assignee) => `INSERT INTO "CommercialCase" (id, origin, "zohoLeadId", "customerName", "phoneE164", "locationText", city, "assignedStaffId", "createdByStaffId", "createdAt", "updatedAt")
  VALUES (${quote(randomUUID())}, 'ZOHO_LEAD', ${quote(lead)}, 'E2E Example', '+910000000000', 'Panaji', 'Goa', ${quote(assignee)}, ${quote(admin)}, now(), now());`;
psql(kase(leads.assigned, asha) + kase(leads.unassigned, rohan));

const out = path.resolve(import.meta.dirname, "../../test-results");
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "real-api-run.json"), JSON.stringify({ leads }));
console.log("real-api fixtures ready");
