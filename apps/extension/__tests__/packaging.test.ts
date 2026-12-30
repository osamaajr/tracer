import { readFileSync, existsSync } from "node:fs";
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
    { VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES: '{"demo":100}' },
  ]) expect(check(unsafe)).toBe(1);
});

it("ships one English listing and injects scripts only on demand", () => {
  const root = new URL("../public/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
  expect(manifest.name).toBe("Tracer — Price Tracker & Price Drop Alerts");
  expect(manifest.description).not.toMatch(/__MSG|purchas|protect/i);
  expect(manifest.default_locale).toBeUndefined();
  expect(manifest.content_scripts).toBeUndefined();
  expect(existsSync(new URL("_locales/ar/messages.json", root))).toBe(false);
  const popup = readFileSync(new URL("../popup.html", root), "utf8");
  expect(popup).not.toMatch(/purchas|protected|already bought|receipt|arabic|[\u0600-\u06ff]/i);
});
