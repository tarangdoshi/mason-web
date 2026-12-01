import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/* The offline scenario against a REAL local mason-api (no mock, no stubs): staff price list with ETag/304, Lost,
   Idempotency-Key and agent Accept as merged in mason-api #56. Not part of `pnpm test:e2e:proposals` or CI.

   Needs: a mason-api checkout at REAL_API_DIR (dependencies installed), a LOCAL Postgres database at
   REAL_API_DATABASE_URL with mason-api's migrations applied and `pnpm seed` run, and the seed staff logins from
   mason-api src/seed.ts in REAL_API_ADMIN_EMAIL/_PASSWORD and REAL_API_AGENT_EMAIL/_PASSWORD (asha@) and
   REAL_API_OTHER_AGENT_EMAIL/_PASSWORD (rohan@). Fixtures: e2e/proposals/real-api-setup.mjs (runs first).
   Run: pnpm exec playwright test --config e2e/proposals/real-api.config.ts */

const ROOT = path.resolve(__dirname, "../..");
const API_PORT = 4420;
const WEB_PORT = 3420;
const api = `http://127.0.0.1:${API_PORT}`;
// Synthetic, test-only (not a real secret): the same value on both sides, as in Production.
const SIGNING_SECRET = "e2e-only-proposals-web-signing-secret-0000";
const apiDir = process.env.REAL_API_DIR ?? "";
const databaseUrl = process.env.REAL_API_DATABASE_URL ?? "";

export default defineConfig({
  testDir: ".",
  testMatch: /real-api\.spec\.ts$/,
  outputDir: "../../test-results/proposals-real-api",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, trace: "retain-on-failure" },
  metadata: { api },
  projects: [{ name: "ipad-landscape", use: { ...devices["iPad (gen 7) landscape"], browserName: "chromium", defaultBrowserType: "chromium" } }],
  webServer: [
    {
      command: `node --import tsx e2e/proposals/real-api-setup.mjs && cd ${JSON.stringify(apiDir)} && node --import tsx src/index.ts`,
      cwd: ROOT,
      url: `${api}/health`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        REAL_API_DATABASE_URL: databaseUrl,
        DATABASE_URL: databaseUrl,
        PORT: String(API_PORT),
        JWT_SECRET: "e2e-only-local-jwt-secret-not-real-000000",
        PROPOSALS_ENABLED: "true",
        PROPOSALS_WEB_SIGNING_SECRET: SIGNING_SECRET,
        PROPOSALS_PUBLIC_BASE_URL: `http://127.0.0.1:${WEB_PORT}`
      }
    },
    {
      command: `pnpm exec next dev -p ${WEB_PORT}`,
      cwd: ROOT,
      url: `http://127.0.0.1:${WEB_PORT}/crm/login`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        AEGIS_DIST_DIR: ".next-e2e-proposals-real",
        NEXT_PUBLIC_API_URL: api,
        NEXT_PUBLIC_PROPOSALS_ENABLED: "true",
        PROPOSALS_CONTENT_SOURCE: "seed",
        PROPOSALS_SHARE_ORIGIN: `http://127.0.0.1:${WEB_PORT}`,
        NEXT_PUBLIC_PROPOSALS_SW_DEV: "true",
        PROPOSALS_WEB_SIGNING_SECRET: SIGNING_SECRET,
        NEXT_TELEMETRY_DISABLED: "1"
      }
    }
  ]
});
