import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const validate = fileURLToPath(new URL("../scripts/validate-release.mjs", import.meta.url));

it("requires HTTPS service endpoints and excludes diagnostics and demos from releases", () => {
  const env = {
    VITE_TRACER_API_BASE_URL: "https://api.example.com",
    VITE_TRACER_DASHBOARD_BASE_URL: "https://example.com",
  };
  const check = (overrides: Record<string, string>) =>
    spawnSync(process.execPath, [validate], { env: { ...env, ...overrides } }).status;
  expect(check({})).toBe(0);
  for (const unsafe of [
    { VITE_TRACER_API_BASE_URL: "http://localhost:4000" },
    { VITE_TRACER_API_BASE_URL: "https://user@example.com" },
    { VITE_TRACER_DASHBOARD_BASE_URL: "https://example.com/?preview=1" },
    { VITE_TRACER_STARTUP_TRACE: "1" },
    { VITE_TRACER_COLLECTIONS_PREVIEW: "1" },
    { VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES: '{"demo":100}' },
  ]) expect(check(unsafe)).toBe(1);
});
