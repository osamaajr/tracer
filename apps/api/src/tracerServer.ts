import { exhaustedQuota, sendQuotaUnavailable } from "./databaseQuota";
import { memoryGrowthStore, registerGrowth } from "./growth";
import cors from "@fastify/cors";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { z } from "zod";
import {
  findProtectedPurchaseForDraft,
  formatMoney,
  protectPurchase,
  runPriceMonitoringCycle,
  updateOpportunityStatus,
  validatePurchaseDraft,
  type TracerRepository,
  type ActivityEventRecord,
  type PriceFetcher,
  type PurchaseDraft,
  type PurchaseLineItemDraft,
  normalizeSavedUrl,
  type SavedItem,
} from "@tracer/core";
import { requireAuthenticatedUser } from "./auth";
import { type ApiConfig, loadConfig, maintenanceEnabled } from "./config";
import { createDevFixturePriceFetcher } from "./devFixturePriceFetcher";
import { HttpPriceFetcher } from "./httpPriceFetcher";
import { FileTracerRepository } from "./repositories/fileTracerRepository";
import { PostgresTracerRepository } from "./repositories/postgresTracerRepository";
import { runSavedWatchCycle } from './savedWatchMonitor';
import { registerApiRateLimit } from "./rateLimit";
import {
  devMonitoringQuerySchema,
  lineItemSchema,
  monitoringSettingsSchema,
  opportunityParamsSchema,
  protectPurchaseRequestSchema,
  purchaseDraftSchema,
  purchaseParamsSchema,
} from "./schemas";
import {
  derivePurchaseMonitoringState,
  isActionableOpportunityStatus,
  readMoney,
  serializeActivityEvent,
  serializeOpportunity,
} from "./serializers";

export interface CreateServerOptions {
  config?: ApiConfig;
  repository?: TracerRepository;
  priceFetcher?: PriceFetcher;
  savedPriceFetcher?: PriceFetcher;
  savedWatchRepository?: FileTracerRepository;
}

type OpportunityRouteRequest = FastifyRequest<{
  Params: {
    opportunityId: string;
  };
}>;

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
  const configuredPriceFetcher = options.priceFetcher;
  const livePriceFetcher = configuredPriceFetcher ?? new HttpPriceFetcher();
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

  app.get("/api/cron/monitor", async (request, reply) => {
    if (!config.cronSecret || request.headers.authorization !== `Bearer ${config.cronSecret}`) {
      return reply.code(401).send({ error: "authentication_required" });
    }
    const summary = await runPriceMonitoringCycle({ repository, priceFetcher: livePriceFetcher });
    return { ok: true, summary };
  });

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

  app.post("/api/purchases/protect", async (request, reply) => {
    const user = requireAuthenticatedUser(request, config);
    const parsed = protectPurchaseRequestSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
    }

    const purchaseDraft = toPurchaseDraft(parsed.data.purchaseDraft);
    const validationErrors = validatePurchaseDraft(purchaseDraft);
    if (validationErrors.length > 0) {
      return reply.code(422).send({
        error: "unsupported_purchase",
        details: validationErrors,
      });
    }

    const result = await protectPurchase(repository, {
      userId: user.id,
      draft: purchaseDraft,
    });

    const statusCode = result.accepted.length > 0 ? 201 : 422;
    return reply.code(statusCode).send({
      userId: user.id,
      ...result,
    });
  });

  app.post("/api/purchases/protection-status", async (request, reply) => {
    const user = requireAuthenticatedUser(request, config);
    const parsed = protectPurchaseRequestSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
    }

    const purchaseDraft = toPurchaseDraft(parsed.data.purchaseDraft);
    const validationErrors = validatePurchaseDraft(purchaseDraft);
    if (validationErrors.length > 0) {
      return reply.code(422).send({
        error: "unsupported_purchase",
        details: validationErrors,
      });
    }

    const result = await findProtectedPurchaseForDraft(repository, {
      userId: user.id,
      draft: purchaseDraft,
    });

    return {
      userId: user.id,
      ...result,
      purchase: result.purchase
        ? {
            ...result.purchase,
            pricePaidDisplay: formatMoney(result.purchase.orderTotalPaid ?? result.purchase.pricePaid),
          }
        : null,
    };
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

    const previous = await repository.getMonitoringPreference(user.id);
    const now = new Date().toISOString();
    const monitoring = await repository.setMonitoringEnabled(
      user.id,
      parsed.data.enabled,
      now,
    );

    if (previous.enabled !== monitoring.enabled) {
      const purchases = await repository.listPurchasesForUser(user.id);
      const type = monitoring.enabled ? "monitoring_resumed" : "monitoring_paused";
      for (const purchase of purchases.filter(
        (candidate) => candidate.protectionStatus === "active",
      )) {
        await repository.recordActivityEvent({
          userId: user.id,
          purchaseId: purchase.id,
          productId: purchase.productId,
          type,
          occurredAt: now,
          createdAt: now,
          metadata: {},
          dedupeKey: `${purchase.id}:${type}:${now}`,
        });
      }
    }

    return { userId: user.id, monitoringEnabled: monitoring.enabled };
  });

  app.get("/api/dashboard", async (request) => {
    const user = requireAuthenticatedUser(request, config);
    const view = repository instanceof PostgresTracerRepository ? await repository.snapshot(user.id, "dashboard") : repository;
    const purchases = await view.listPurchasesForUser(user.id);
    const monitoring = await view.getMonitoringPreference(user.id);
    const products = await view.listProductsByIds(
      purchases.map((purchase) => purchase.productId),
    );
    const opportunities = await view.listOpportunitiesForUser(user.id);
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
        const state = derivePurchaseMonitoringState({
          purchase,
          latest,
          activity: purchaseActivity,
          monitoringEnabled: monitoring.enabled,
        });

        return {
          ...purchase,
          imageUrl: product?.imageUrl ?? null,
          retailerName: purchase.retailerName || purchase.retailerId,
          pricePaidDisplay: formatMoney(purchase.pricePaid),
          orderTotalPaidDisplay: purchase.orderTotalPaid ? formatMoney(purchase.orderTotalPaid) : null,
          currentPrice: latest?.price ?? null,
          currentPriceDisplay: latest ? formatMoney(latest.price) : null,
          lastCheckedAt: latest?.observedAt ?? null,
          monitoringStatus: state.status,
          saving: state.saving,
          savingDisplay: state.saving ? formatMoney(state.saving) : null,
          savingPercentageBps: state.savingPercentageBps,
          priceDropDetectedAt: state.priceDropDetectedAt,
          recentActivity: purchaseActivity
            .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
            .map((event) => serializeActivityEvent(event, purchase.retailerName)),
        };
      }),
      opportunities: opportunities.map(serializeOpportunity),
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
    const view = repository instanceof PostgresTracerRepository ? await repository.snapshot(user.id, "sync") : repository;
    const purchases = await view.listPurchasesForUser(user.id);
    const opportunities = await view.listOpportunitiesForUser(user.id);
    const actionableOpportunities = opportunities.filter((opportunity) =>
      isActionableOpportunityStatus(opportunity.status),
    );
    const activity = await view.listActivityEventsForPurchases(
      purchases.map((purchase) => purchase.id),
      100,
    );
    const purchaseById = new Map(purchases.map((purchase) => [purchase.id, purchase]));
    const priceDrops = activity.flatMap((event) => {
      if (event.type !== "price_dropped") {
        return [];
      }
      const purchase = purchaseById.get(event.purchaseId);
      const currentPrice = readMoney(event.metadata.currentPrice);
      const saving = readMoney(event.metadata.savingAgainstPaid);
      if (!purchase || !currentPrice || !saving || saving.amountMinor <= 0) {
        return [];
      }
      return [{
        eventId: event.id,
        purchaseId: purchase.id,
        productName: purchase.productName,
        currentPriceDisplay: formatMoney(currentPrice),
        savingDisplay: formatMoney(saving),
        detectedAt: event.occurredAt,
      }];
    });

    return {
      userId: user.id,
      generatedAt: new Date().toISOString(),
      protectedPurchaseCount: purchases.length,
      openOpportunityCount: actionableOpportunities.length,
      opportunities: actionableOpportunities.map(serializeOpportunity),
      priceDrops,
    };
  });

  app.post<{ Params: { opportunityId: string } }>(
    "/api/opportunities/:opportunityId/viewed",
    async (request, reply) => {
      return updateOpportunityFromRoute(request, reply, "viewed");
    },
  );

  app.post<{ Params: { opportunityId: string } }>(
    "/api/opportunities/:opportunityId/claim-clicked",
    async (request, reply) => {
      return updateOpportunityFromRoute(request, reply, "claim_clicked");
    },
  );

  app.post<{ Params: { opportunityId: string } }>(
    "/api/opportunities/:opportunityId/dismiss",
    async (request, reply) => {
      return updateOpportunityFromRoute(request, reply, "dismissed");
    },
  );

  const activePriceChecks = new Map<string, ReturnType<typeof runPriceMonitoringCycle>>();
  app.post<{ Params: { purchaseId: string } }>("/api/purchases/:purchaseId/check-price", async (request, reply) => {
    const user = requireAuthenticatedUser(request, config);
    const { purchaseId } = purchaseParamsSchema.parse(request.params);
    const purchase = (await repository.listPurchasesForUser(user.id)).find((item) => item.id === purchaseId);
    if (!purchase) return reply.code(404).send({ error: "Protected purchase not found" });
    const preference = await repository.getMonitoringPreference(user.id);
    if (!preference.enabled) return reply.code(409).send({ error: "monitoring_paused" });
    let check = activePriceChecks.get(purchase.productId);
    if (!check) {
      check = runPriceMonitoringCycle({ repository, priceFetcher: livePriceFetcher, productIds: [purchase.productId] })
        .finally(() => activePriceChecks.delete(purchase.productId));
      activePriceChecks.set(purchase.productId, check);
    }
    const summary = await check;
    if (!summary.checkedProducts || summary.failures.length) {
      return reply.code(502).send({ error: "price_check_unavailable" });
    }
    return { ok: true };
  });

  app.post("/api/monitoring/run", async (request, reply) => {
    if (!config.enableDevEndpoints) {
      return reply.code(404).send({ error: "not_found" });
    }
    const user = requireAuthenticatedUser(request, config);
    const summary = await runPriceMonitoringCycle({
      repository,
      priceFetcher: livePriceFetcher,
    });

    return {
      userId: user.id,
      summary,
    };
  });

  app.post("/api/dev/run-monitoring", async (request, reply) => {
    if (!config.enableDevEndpoints) {
      return reply.code(404).send({ error: "not_found" });
    }

    const parsed = devMonitoringQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
    }

    const fixture = parsed.data.fixture ?? "dropped";
    const fixtureWasRequested = parsed.data.fixture !== undefined;
    const now =
      fixture === "paid"
        ? "2026-09-01T08:00:00.000Z"
        : "2026-09-02T08:00:00.000Z";
    const summary = await runPriceMonitoringCycle({
      repository,
      priceFetcher: fixtureWasRequested
        ? createDevFixturePriceFetcher(now, fixture)
        : configuredPriceFetcher ?? createDevFixturePriceFetcher(now, fixture),
      now,
    });

    return { summary };
  });

  return app;

  async function updateOpportunityFromRoute(
    request: OpportunityRouteRequest,
    reply: FastifyReply,
    status: "viewed" | "claim_clicked" | "dismissed",
  ) {
    const user = requireAuthenticatedUser(request, config);
    const parsed = opportunityParamsSchema.safeParse(request.params);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
    }

    const result = await updateOpportunityStatus({
      repository,
      userId: user.id,
      opportunityId: parsed.data.opportunityId,
      status,
    });

    if (!result.opportunity) {
      return reply.code(404).send({ error: "opportunity_not_found" });
    }

    return {
      opportunity: serializeOpportunity(result.opportunity),
      changed: result.changed,
    };
  }
}

function toPurchaseDraft(input: z.infer<typeof purchaseDraftSchema>): PurchaseDraft {
  const draft: PurchaseDraft = {
    retailerId: input.retailerId,
    retailerName: input.retailerName,
    storeHost: input.storeHost,
    sourceUrl: input.sourceUrl,
    purchasedAt: input.purchasedAt,
    lineItems: input.lineItems.map(toPurchaseLineItemDraft),
    captureMethod: input.captureMethod,
    captureConfidence: input.captureConfidence,
  };

  if (input.orderReference) {
    draft.orderReference = input.orderReference;
  }
  if (input.orderTotalPaid) {
    draft.orderTotalPaid = input.orderTotalPaid;
  }

  return draft;
}

function toPurchaseLineItemDraft(
  input: z.infer<typeof lineItemSchema>,
): PurchaseLineItemDraft {
  const item: PurchaseLineItemDraft = {
    productName: input.productName,
    quantity: input.quantity,
    pricePaid: input.pricePaid,
  };

  if (input.productUrl) {
    item.productUrl = input.productUrl;
  }
  if (input.productUrlConfidence) {
    item.productUrlConfidence = input.productUrlConfidence;
  }
  if (input.externalProductId) {
    item.externalProductId = input.externalProductId;
  }
  if (input.sku) {
    item.sku = input.sku;
  }
  if (input.imageUrl) {
    item.imageUrl = input.imageUrl;
  }

  return item;
}
