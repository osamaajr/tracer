import { describe, expect, it, vi } from "vitest";
import { InMemoryTracerRepository, gbp, protectPurchase, type PurchaseDraft } from "@tracer/core";
import { readFileSync } from "node:fs";
import { createTracerServer } from "../tracerServer";
import { loadConfig } from "../config";
import { FileTracerRepository } from "../repositories/fileTracerRepository";

const purchaseDraft: PurchaseDraft = {
  retailerId: "john-lewis",
  retailerName: "John Lewis",
  storeHost: "www.johnlewis.com",
  sourceUrl: "https://www.johnlewis.com/checkout/order-confirmation/JL-12345678",
  orderReference: "JL-12345678",
  purchasedAt: "2026-08-30T09:15:00.000Z",
  captureMethod: "retailer_adapter",
  captureConfidence: "high",
  lineItems: [
    {
      productName:
        "Sony WH-1000XM6 Wireless Bluetooth Noise Cancelling Headphones, Black",
      quantity: 1,
      pricePaid: gbp(34_999),
      productUrl:
        "https://www.johnlewis.com/sony-wh-1000xm6-wireless-bluetooth-noise-cancelling-headphones-black/p1122334",
      productUrlConfidence: "high",
      externalProductId: "p1122334",
      sku: "JL-SNY-XM6-BLK",
    },
  ],
};

describe("retired purchase protection", () => {
  const config = loadConfig({ NODE_ENV: "production", CRON_SECRET: "fixture-key" });

  it.each([
    ["GET", "/api/cron/monitor"],
    ["POST", "/api/purchases/protect"],
    ["POST", "/api/purchases/protection-status"],
    ["POST", "/api/purchases/old-id/check-price"],
    ["POST", "/api/monitoring/run"],
    ["POST", "/api/dev/run-monitoring"],
    ["POST", "/api/opportunities/old-id/viewed"],
    ["POST", "/api/opportunities/old-id/claim-clicked"],
    ["POST", "/api/opportunities/old-id/dismiss"],
  ] as const)("rejects %s %s before parsing a receipt or accessing a store", async (method, url) => {
    const repository = new InMemoryTracerRepository();
    const read = vi.spyOn(repository, "listPurchasesForUser");
    const run = vi.spyOn(repository, "listProductsForMonitoring");
    const app = await createTracerServer({ config, repository });
    try {
      const response = await app.inject({
        method, url,
        headers: { "content-type": "application/json", "x-tracer-user-id": "a".repeat(64), authorization: "Bearer fixture-key" },
        ...(method === "POST" ? { payload: "{malformed" } : {}),
      });
      expect(response.statusCode).toBe(410);
      expect(response.json()).toEqual({ error: "purchase_protection_retired" });
      expect(read).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("does not schedule a checkout check and still runs authenticated Saved jobs", async () => {
    const deployment = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
    expect(Object.keys(deployment.schedules)).toEqual(["monitor-saved"]);
    const repository = new FileTracerRepository(":memory:");
    const claim = vi.spyOn(repository, "claimSavedWatches").mockResolvedValue([]);
    const app = await createTracerServer({ config, repository });
    try {
      const url = deployment.schedules["monitor-saved"].path;
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await app.inject({ url, headers: { authorization: "Bearer fixture-key" } })).statusCode).toBe(200);
      expect(claim).toHaveBeenCalledOnce();
    } finally { await app.close(); }
  });

  it("silences old clients without querying the store or allowing unauthenticated reads", async () => {
    const repository = new InMemoryTracerRepository();
    const read = vi.spyOn(repository, "listPurchasesForUser");
    const app = await createTracerServer({ config, repository });
    try {
      const url = "/api/extension/sync";
      for (const endpoint of [url, "/api/dashboard", "/api/purchases/old/price-history"]) {
        expect((await app.inject({ url: endpoint })).statusCode).toBe(401);
      }
      const result = await app.inject({ url, headers: { "x-tracer-user-id": "a".repeat(64) } });
      expect(result.json()).toMatchObject({
        protectedPurchaseCount: 0, openOpportunityCount: 0, opportunities: [], priceDrops: [],
      });
      expect(read).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("preserves historical rows across settings changes and allows only their owner to read or remove them", async () => {
    const repository = new InMemoryTracerRepository();
    const userId = "fixture_user";
    await protectPurchase(repository, { userId, draft: purchaseDraft });
    const previous = structuredClone(await repository.listPurchasesForUser(userId));
    expect(previous).toHaveLength(1);
    const url = "/api/purchases/" + previous[0]!.id;
    const headers = { "x-tracer-user-id": userId };
    const app = await createTracerServer({ config: loadConfig({}), repository });
    try {
      for (const enabled of [false, true]) {
        const response = await app.inject({ method: "PUT", url: "/api/settings/monitoring", payload: { enabled }, headers });
        expect(response.json()).toMatchObject({ monitoringEnabled: enabled });
      }
      const own = await app.inject({ url: "/api/dashboard", headers });
      expect(own.json()).toMatchObject({ purchases: [{ id: previous[0]!.id, monitoringStatus: "monitoring_paused" }], opportunities: [] });
      expect((await app.inject({ url: "/api/dashboard" })).json().purchases).toEqual([]);
      expect((await app.inject({ url: url + "/price-history" })).statusCode).toBe(404);
      expect((await app.inject({ url: url + "/price-history", headers })).statusCode).toBe(200);
      expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(404);
      expect(await repository.listPurchasesForUser(userId)).toEqual(previous);
      expect((await app.inject({ method: "DELETE", url, headers })).statusCode).toBe(204);
      expect(await repository.listPurchasesForUser(userId)).toEqual([]);
    } finally { await app.close(); }
  });
});
