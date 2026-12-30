import { exhaustedQuota, sendQuotaUnavailable } from "./databaseQuota";
import { memoryGrowthStore, registerGrowth } from "./growth";
import cors from "@fastify/cors";
import Fastify, {
  type FastifyInstance,
} from "fastify";
import { z } from "zod";
import {
  formatMoney,
  type TracerRepository,
  type ActivityEventRecord,
  type PriceFetcher,
  normalizeSavedUrl,
  type SavedItem,
} from "@tracer/core";
import { requireAuthenticatedUser } from "./auth";
import { type ApiConfig, loadConfig, maintenanceEnabled } from "./config";
import { HttpPriceFetcher } from "./httpPriceFetcher";
import { FileTracerRepository } from "./repositories/fileTracerRepository";
import { PostgresTracerRepository } from "./repositories/postgresTracerRepository";
import { runSavedWatchCycle } from './savedWatchMonitor';
import { registerApiRateLimit } from "./rateLimit";
import { monitoringSettingsSchema, purchaseParamsSchema } from "./schemas";
import { serializeActivityEvent } from "./serializers";

export interface CreateServerOptions {
  config?: ApiConfig;
  repository?: TracerRepository;
  savedPriceFetcher?: PriceFetcher;
  savedWatchRepository?: FileTracerRepository;
}

const savedWatchlistSchema = z.object({
  monitoringEnabled: z.boolean(),
  items: z.array(z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(2).max(300),
    retailer: z.string().min(1).max(120),
    retailerId: z.string().min(1).max(120),
    canonicalUrl: z.string().url().max(2048),
    savedAt: z.iso.datetime(),
    savedPrice: z.object({ amountMinor: z.number().int().positive(), currency: z.string().regex(/^[A-Z]{3}$/) }).optional(),
    sku: z.string().max(120).optional(),
    externalProductId: z.string().max(120).optional(),
  })).max(50),
});

export async function createTracerServer(
  options: CreateServerOptions = {},
): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  if (config.maintenance || maintenanceEnabled()) {
    // Never register normal handlers, parse request bodies, log URLs or open
    // a data store while frozen. Even GET handlers may initialise the schema.
    const frozen = Fastify({ logger: false, rewriteUrl: () => "/maintenance" });
    frozen.addHook("onRequest", async (_request, reply) => {
      return reply.code(503).header("cache-control", "private, no-store")
        .header("retry-after", "300").send({ error: "maintenance" });
    });
    return frozen;
  }
  const repository = options.repository ?? (config.databaseUrl
    ? new PostgresTracerRepository(config.databaseUrl, config.databaseProvider === "supabase")
    : new FileTracerRepository(config.dataFile));
  const savedWatchRepository = options.savedWatchRepository ?? (repository instanceof FileTracerRepository ? repository : null);
  const savedPriceFetcher = options.savedPriceFetcher ?? new HttpPriceFetcher({
    maxAttempts: 1, requestTimeoutMs: 6_000,
  });
  const app = Fastify({
    logController: new Fastify.LogController({
      disableRequestLogging: request => /^\/api\/(?:ops\/)?growth(?:[/?]|$)/.test(request.url),
    }),
    trustProxy: process.env.NODE_ENV === "production",
    logger:
      process.env.NODE_ENV === "test"
        ? false
        : {
            level: process.env.LOG_LEVEL ?? "info",
          },
  });

  app.addHook("onRequest", async (request, reply) => {
    if (/^\/api\/(?:ops\/)?growth(?:[/?]|$)/.test(request.url)) reply.header("cache-control", "private, no-store");
  });
  await app.register(cors, {
    origin: [/^chrome-extension:\/\//, /^http:\/\/localhost:\d+$/],
  });
  if (!config.enableDevAuth) registerApiRateLimit(app);
  if (!options.repository && repository instanceof PostgresTracerRepository) {
    app.addHook("onClose", async () => repository.close());
  }

  app.setErrorHandler((error, request, reply) => {
    const message = error instanceof Error ? error.message : "Unknown error";

    if (
      message === "Authentication required" ||
      message === "Extension token authentication is not configured"
    ) {
      return reply.code(401).send({
        error: "authentication_required",
        message,
      });
    }

    if (exhaustedQuota(error)) return sendQuotaUnavailable(reply, error);
    // Driver errors may carry query parameters or a failed row. Log the
    // registered route template only, without the request path or payload.
    app.log.error({ event: "api_request_failed", method: request.method, route: request.routeOptions.url });
    return reply.code(500).send({ error: "internal_server_error" });
  });

  const growth = repository instanceof PostgresTracerRepository ? repository.growth : memoryGrowthStore();
  registerGrowth(app, growth, config);

  app.get("/health", async () => {
    if (repository instanceof PostgresTracerRepository) {
      await repository.checkHealth();
    }
    return { ok: true, service: "tracer-api" };
  });

  // A legacy extension may still post a receipt. End these requests before
  // parsing the body, reading a database or contacting a retailer.
  const retiredRoutes = [
    "/api/purchases/protect", "/api/purchases/protection-status",
    "/api/purchases/:purchaseId/check-price", "/api/opportunities/:opportunityId/viewed",
    "/api/opportunities/:opportunityId/claim-clicked", "/api/opportunities/:opportunityId/dismiss",
    "/api/monitoring/run", "/api/dev/run-monitoring",
  ];
  for (const url of [...retiredRoutes, "/api/cron/monitor"]) {
    app.route({
      method: url === "/api/cron/monitor" ? "GET" : "POST", url,
      onRequest: async (_request, reply) => reply.code(410).header("cache-control", "no-store")
        .send({ error: "purchase_protection_retired" }),
      handler: async (_request, reply) => reply.code(410).send(),
    });
  }

  app.get('/api/cron/saved', async (request, reply) => {
    if (!config.cronSecret || request.headers.authorization !== `Bearer ${config.cronSecret}`) {
      return reply.code(401).send({ error: 'authentication_required' });
    }
    if (!savedWatchRepository) return reply.code(503).send({ error: 'saved_monitoring_not_configured' });
    return { ok: true, summary: await runSavedWatchCycle(savedWatchRepository, savedPriceFetcher) };
  });

  app.put('/api/saved-watchlist', async (request, reply) => {
    const user = requireAuthenticatedUser(request, config);
    if (!savedWatchRepository) return reply.code(503).send({ error: 'saved_monitoring_not_configured' });
    const parsed = savedWatchlistSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_saved_watchlist' });
    let items: SavedItem[];
    try {
      items = parsed.data.items.map(({ savedPrice, sku, externalProductId, ...item }) => ({
        ...item,
        canonicalUrl: normalizeSavedUrl(item.canonicalUrl),
        status: 'saved' as const,
        ...(savedPrice ? { savedPrice } : {}),
        ...(sku ? { sku } : {}),
        ...(externalProductId ? { externalProductId } : {}),
      }));
      if (new Set(items.map(item => item.id)).size !== items.length ||
          items.some(item => !new URL(item.canonicalUrl).hostname || !item.retailerId.trim())) {
        throw new Error('Invalid saved item identity');
      }
    } catch {
      return reply.code(400).send({ error: 'invalid_saved_watchlist' });
    }
    const watches = await savedWatchRepository.replaceSavedWatches(user.id, items, parsed.data.monitoringEnabled);
    return { items: watches.map(({ userId: _userId, lastSyncedAt: _syncedAt, ...item }) => item) };
  });

  app.get('/api/saved-watchlist', async (request, reply) => {
    const user = requireAuthenticatedUser(request, config);
    if (!savedWatchRepository) return reply.code(503).send({ error: 'saved_monitoring_not_configured' });
    const watches = await savedWatchRepository.listSavedWatches(user.id);
    return { items: watches.map(({ userId: _userId, lastSyncedAt: _syncedAt, ...item }) => item) };
  });

  app.get("/api/settings", async (request) => {
    const user = requireAuthenticatedUser(request, config);
    const monitoring = await repository.getMonitoringPreference(user.id);
    return { userId: user.id, monitoringEnabled: monitoring.enabled };
  });

  app.put("/api/settings/monitoring", async (request, reply) => {
    const user = requireAuthenticatedUser(request, config);
    const parsed = monitoringSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
    }

    const now = new Date().toISOString();
    const monitoring = await repository.setMonitoringEnabled(
      user.id,
      parsed.data.enabled,
      now,
    );

    return { userId: user.id, monitoringEnabled: monitoring.enabled };
  });

  // Read and delete access for the original installation only. Keep legacy
  // rows intact for encrypted exports, including any historical opportunities.
  app.get("/api/dashboard", async (request) => {
    const user = requireAuthenticatedUser(request, config);
    const view = repository instanceof PostgresTracerRepository ? await repository.snapshot(user.id, "dashboard") : repository;
    const purchases = await view.listPurchasesForUser(user.id);
    const products = await view.listProductsByIds(
      purchases.map((purchase) => purchase.productId),
    );
    const latestObservations = await view.listLatestObservationsByProductIds(
      purchases.map((purchase) => purchase.productId),
    );
    const activityEvents = await view.listActivityEventsForPurchases(
      purchases.map((purchase) => purchase.id),
      8,
    );
    const latestByProductId = new Map(
      latestObservations.map((latest) => [latest.productId, latest.observation]),
    );
    const productById = new Map(products.map((product) => [product.id, product]));
    const activityByPurchaseId = new Map<string, ActivityEventRecord[]>();
    for (const event of activityEvents) {
      const current = activityByPurchaseId.get(event.purchaseId) ?? [];
      current.push(event);
      activityByPurchaseId.set(event.purchaseId, current);
    }

    return {
      userId: user.id,
      purchases: purchases.map((purchase) => {
        const latest = latestByProductId.get(purchase.productId);
        const product = productById.get(purchase.productId);
        const purchaseActivity = activityByPurchaseId.get(purchase.id) ?? [];
        return {
          ...purchase,
          imageUrl: product?.imageUrl ?? null,
          retailerName: purchase.retailerName || purchase.retailerId,
          pricePaidDisplay: formatMoney(purchase.pricePaid),
          orderTotalPaidDisplay: purchase.orderTotalPaid ? formatMoney(purchase.orderTotalPaid) : null,
          currentPrice: latest?.price ?? null,
          currentPriceDisplay: latest ? formatMoney(latest.price) : null,
          lastCheckedAt: latest?.observedAt ?? null,
          monitoringStatus: "monitoring_paused",
          saving: null,
          savingDisplay: null,
          savingPercentageBps: null,
          priceDropDetectedAt: null,
          recentActivity: purchaseActivity
            .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
            .map((event) => serializeActivityEvent(event, purchase.retailerName)),
        };
      }),
      opportunities: [],
    };
  });

  app.get<{ Params: { purchaseId: string } }>(
    "/api/purchases/:purchaseId/price-history",
    async (request, reply) => {
      const user = requireAuthenticatedUser(request, config);
      const { purchaseId } = purchaseParamsSchema.parse(request.params);
      const view = repository instanceof PostgresTracerRepository ? await repository.snapshot(user.id, "history", purchaseId) : repository;
      const purchase = (await view.listPurchasesForUser(user.id))
        .find((candidate) => candidate.id === purchaseId);
      if (!purchase) {
        return reply.code(404).send({ error: "Protected purchase not found" });
      }
      const observations = await view.listPriceObservationsByProductIds(
        [purchase.productId],
        5_000,
      );
      return {
        observations: observations.map((observation) => ({
          observedAt: observation.observedAt,
          price: observation.price,
          availability: observation.availability,
        })),
      };
    },
  );

  app.delete<{ Params: { purchaseId: string } }>(
    "/api/purchases/:purchaseId",
    async (request, reply) => {
      const user = requireAuthenticatedUser(request, config);
      const parsed = purchaseParamsSchema.safeParse(request.params);

      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_request" });
      }

      const deleted = await repository.deletePurchaseForUser(parsed.data.purchaseId, user.id);
      if (!deleted) {
        return reply.code(404).send({ error: "purchase_not_found" });
      }

      return reply.code(204).send();
    },
  );

  app.get("/api/extension/sync", async (request) => {
    const user = requireAuthenticatedUser(request, config);
    // Older builds poll here even when no purchases exist. Stop stale alerts
    // without waking the database or altering saved-watch sync.
    return {
      userId: user.id, generatedAt: new Date().toISOString(),
      protectedPurchaseCount: 0, openOpportunityCount: 0, opportunities: [], priceDrops: [],
    };
  });

  return app;
}
