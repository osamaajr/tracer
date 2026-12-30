import { InMemoryTracerRepository } from "@tracer/core";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../config";
import { FileTracerRepository } from "../repositories/fileTracerRepository";
import { startMonitoringScheduler } from "../monitoringScheduler";
import { createTracerServer } from "../tracerServer";

const openDatabase = vi.hoisted(() => vi.fn(() => {
  throw new Error("Database opened during maintenance");
}));
vi.mock("postgres", () => ({ default: openDatabase }));

const source = "postgres://source.invalid/example";
const target = "postgresql://fixture:test-only@aws-0-eu-west-2.pooler.supabase.com:6543/postgres?sslmode=require";
const selected = {
  TRACER_DATABASE_PROVIDER: "supabase",
  TRACER_DB_POSTGRES_URL: target,
  DATABASE_URL: source,
};
const frozen = {
  ...selected, NODE_ENV: "production", VERCEL: "1", TRACER_MAINTENANCE: "1",
  CRON_SECRET: "test-only", TRACER_MONITOR_TOKEN: "test-only-".repeat(4),
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  openDatabase.mockClear();
});

it("chooses only the selected database and rejects unsafe fallbacks without printing secrets", () => {
  expect(loadConfig({ DATABASE_URL: source, TRACER_DB_POSTGRES_URL: target }).databaseUrl).toBe(source);
  expect(loadConfig({ ...selected, TRACER_DATABASE_PROVIDER: "neon" }).databaseUrl).toBe(source);
  const config = loadConfig(selected);
  expect(config.databaseProvider).toBe("supabase");
  expect(config.databaseUrl).toBe(target);
  expect(() => loadConfig({ ...selected, TRACER_DB_POSTGRES_URL: source }))
    .toThrow("Expected a Supabase PostgreSQL pooler or database URI");
  expect(JSON.stringify(config)).not.toContain(source);
  expect(() => loadConfig({ ...selected, TRACER_DATABASE_PROVIDER: "typo" }))
    .toThrow(/^Invalid TRACER_DATABASE_PROVIDER$/);
  expect(() => loadConfig({ TRACER_DATABASE_PROVIDER: "supabase", DATABASE_URL: source }))
    .toThrow(/^TRACER_DB_POSTGRES_URL is required/);
  for (const url of ["   ", "bad-secret", "https://secret.invalid", "postgres:///missing-host"]) {
    expect(() => loadConfig({ ...selected, TRACER_DB_POSTGRES_URL: url }))
      .toThrow(/^TRACER_DB_POSTGRES_URL (?:is required for the selected provider|must be a PostgreSQL connection string)$/);
  }
});

it("short-circuits all routes, health, jobs and reports before opening storage or parsing bodies", async () => {
  const app = await createTracerServer({ config: loadConfig(frozen) });
  try {
    const routes = [
      ["GET", "/health"], ["HEAD", "/health"],
      ["GET", "/api/cron/monitor"], ["GET", "/api/cron/saved"],
      ["GET", "/api/ops/growth"], ["POST", "/api/growth"],
      ["GET", "/api/dashboard"], ["GET", "/api/extension/sync"],
      ["GET", "/api/settings"], ["PUT", "/api/settings/monitoring"],
      ["GET", "/api/saved-watchlist"], ["PUT", "/api/saved-watchlist"],
      ["POST", "/api/purchases/protect"], ["POST", "/api/purchases/protection-status"],
      ["POST", "/api/purchases/test/check-price"], ["DELETE", "/api/purchases/test"],
      ["GET", "/api/purchases/test/price-history"], ["POST", "/api/opportunities/test/viewed"],
      ["POST", "/api/opportunities/test/claim-clicked"], ["POST", "/api/opportunities/test/dismiss"],
      ["POST", "/api/monitoring/run"], ["POST", "/api/dev/run-monitoring"],
      ["OPTIONS", "/api/growth"], ["PATCH", "/unknown?secret=redacted"], ["GET", "/%E9"],
    ] as const;
    for (const [method, url] of routes) {
      const token = url === "/api/ops/growth" ? frozen.TRACER_MONITOR_TOKEN : frozen.CRON_SECRET;
      const response = await app.inject({
        method, url,
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        ...(method === "POST" ? { payload: "{invalid-json" } : {}),
      });
      expect(response.statusCode, method + " " + url).toBe(503);
      expect(response.headers["retry-after"]).toBe("300");
      expect(response.headers["cache-control"]).toContain("no-store");
      if (method !== "HEAD") expect(response.json()).toEqual({ error: "maintenance" });
    }
    expect(openDatabase).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it("honours the process gate even with injected options and serves normal requests on a fresh start", async () => {
  const options = { config: loadConfig({ TRACER_MAINTENANCE: "0" }), repository: new InMemoryTracerRepository() };
  vi.stubEnv("TRACER_MAINTENANCE", "1");
  const app = await createTracerServer(options);
  vi.stubEnv("TRACER_MAINTENANCE", "0");
  const resumed = await createTracerServer(options);
  try {
    expect((await app.inject({ url: "/health" })).statusCode).toBe(503);
    expect((await resumed.inject({ url: "/health" })).statusCode).toBe(200);
  } finally {
    await app.close();
    await resumed.close();
  }
});

it("keeps the standalone worker idle and prevents new scheduler cycles", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  for (const [key, value] of Object.entries(frozen)) vi.stubEnv(key, value);
  const log = vi.fn();
  const options = {
    repository: new FileTracerRepository(":memory:"),
    priceFetcher: { fetchCurrentPrice: vi.fn() }, log, intervalHours: 1,
  };
  const timers = vi.getTimerCount();
  await import("../monitoringWorker");
  const stop = startMonitoringScheduler(options);
  expect(vi.getTimerCount()).toBe(timers);
  expect(log).not.toHaveBeenCalled();
  expect(openDatabase).not.toHaveBeenCalled();
  stop();
  vi.stubEnv("TRACER_MAINTENANCE", "0");
  const stopRunning = startMonitoringScheduler({ ...options, runImmediately: false });
  vi.stubEnv("TRACER_MAINTENANCE", "1");
  await vi.advanceTimersByTimeAsync(3_600_000);
  stopRunning();
  expect(log.mock.calls.map(([entry]) => entry.event)).toEqual(["monitoring_scheduler_ready"]);
});

it("omits database exception messages from API error and scheduler logs after resuming", async () => {
  const repository = new FileTracerRepository(":memory:");
  const failure = new Error("sensitive test row");
  vi.spyOn(repository, "listPurchasesForUser").mockRejectedValue(failure);
  vi.spyOn(repository, "claimSavedWatches").mockRejectedValue(failure);
  const app = await createTracerServer({ repository, config: loadConfig({}) });
  const error = vi.spyOn(app.log, "error");
  const log = vi.fn();
  const stop = startMonitoringScheduler({ repository, priceFetcher: { fetchCurrentPrice: vi.fn() }, log });
  try {
    const response = await app.inject({ url: "/api/purchases/synthetic-id/price-history" });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "internal_server_error" });
    expect(error.mock.calls).toEqual([[{
      event: "api_request_failed", method: "GET", route: "/api/purchases/:purchaseId/price-history",
    }]]);
    expect(log).toHaveBeenCalledWith({ event: "monitoring_failed", startedAt: expect.any(String) });
    expect(JSON.stringify(log.mock.calls)).not.toContain(failure.message);
  } finally {
    stop();
    await app.close();
  }
});
