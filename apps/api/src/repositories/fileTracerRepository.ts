import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createId,
  type ActivityEventCreateInput,
  type ActivityEventRecord,
  type ActivityEventWriteResult,
  type TracerRepository,
  type LatestObservation,
  type OpportunityCreateInput,
  type OpportunityRecord,
  type OpportunityStatus,
  type OpportunityUpdateInput,
  type PriceObservationCreateInput,
  type PriceObservationRecord,
  type ProductRecord,
  type ProductUpsertInput,
  type PurchaseCreateInput,
  type PurchaseDetailsUpdateInput,
  type PurchaseFingerprint,
  type PurchaseRecord,
  type UserMonitoringPreference,
  type SavedItem,
} from "@tracer/core";
import { clone, emptyStore, isMissingFileError, isMonitoringEnabled, type StoreState, type StoredSavedWatch } from "./fileStore";

type SavedWatchPatch = Omit<Partial<StoredSavedWatch>, 'priceDropAmount' | 'priceDropPercent'> & {
  priceDropAmount?: SavedItem['priceDropAmount'] | undefined;
  priceDropPercent?: number | undefined;
};

function writeMonitoringPreference(
  state: StoreState,
  userId: string,
  enabled: boolean,
  updatedAt: string,
): UserMonitoringPreference {
  const existing = state.monitoringPreferences.find(
    (preference) => preference.userId === userId,
  );
  if (existing) {
    existing.enabled = enabled;
    existing.updatedAt = updatedAt;
    return existing;
  }

  const preference = { userId, enabled, updatedAt };
  state.monitoringPreferences.push(preference);
  return preference;
}

export class FileTracerRepository implements TracerRepository {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async replaceSavedWatches(
    userId: string,
    items: SavedItem[],
    monitoringEnabled?: boolean,
  ): Promise<StoredSavedWatch[]> {
    return this.mutate((state) => {
      const lastSyncedAt = new Date().toISOString();
      // A sync updates both settings and watches under the same lock. Direct
      // repository calls that omit the preference leave it unchanged.
      if (monitoringEnabled !== undefined) {
        writeMonitoringPreference(state, userId, monitoringEnabled, lastSyncedAt);
      }
      const previous = new Map(state.savedWatches.filter(item => item.userId === userId).map(item => [item.id, item]));
      const next = items.map(item => {
        const old = previous.get(item.id);
        const sameBaseline = old?.canonicalUrl === item.canonicalUrl &&
          (!item.savedPrice || old?.savedPrice?.amountMinor === item.savedPrice.amountMinor &&
          old?.savedPrice?.currency === item.savedPrice.currency);
        return sameBaseline ? {
          ...old, name: item.name, retailer: item.retailer, retailerId: item.retailerId,
          sku: item.sku ?? old.sku, externalProductId: item.externalProductId ?? old.externalProductId,
          lastSyncedAt,
        } as StoredSavedWatch : { ...item, userId, lastSyncedAt, monitoringStatus: item.savedPrice ? 'watching' : 'unavailable' } as StoredSavedWatch;
      });
      state.savedWatches = [...state.savedWatches.filter(item => item.userId !== userId), ...next];
      return clone(next);
    });
  }

  async listSavedWatches(userId: string): Promise<StoredSavedWatch[]> {
    const state = await this.read();
    return clone(state.savedWatches.filter(item => item.userId === userId));
  }

  async claimSavedWatches(now: string, limit: number): Promise<StoredSavedWatch[]> {
    return this.mutate((state) => {
      // An uninstalled extension stops renewing its lease. Expire abandoned
      // watches so they do not keep making paid requests indefinitely.
      state.savedWatches = state.savedWatches.filter(item => !item.lastSyncedAt ||
        Date.parse(now) - Date.parse(item.lastSyncedAt) < 45 * 24 * 60 * 60_000);
      const due = state.savedWatches
        .filter(item => isMonitoringEnabled(state, item.userId) &&
          (!item.lastSyncedAt || Date.parse(now) - Date.parse(item.lastSyncedAt) < 30 * 24 * 60 * 60_000) &&
          (!item.lastAttemptedAt || Date.parse(now) - Date.parse(item.lastAttemptedAt) >= 24 * 60 * 60_000))
        .sort((a, b) => (a.lastAttemptedAt ?? '').localeCompare(b.lastAttemptedAt ?? ''))
        .slice(0, limit);
      for (const item of due) item.lastAttemptedAt = now;
      return clone(due);
    });
  }

  async updateSavedWatch(userId: string, id: string, canonicalUrl: string, update: SavedWatchPatch): Promise<void> {
    await this.mutate((state) => {
      const item = state.savedWatches.find(watch => watch.userId === userId && watch.id === id && watch.canonicalUrl === canonicalUrl);
      if (item) Object.assign(item, update);
    });
  }

  async upsertProduct(input: ProductUpsertInput): Promise<ProductRecord> {
    return this.mutate((state) => {
      const existing = state.products.find((product) => {
        const sameRetailer = product.retailerId === input.retailerId;
        if (!sameRetailer) return false;
        const sameExternalId =
          input.externalProductId && product.externalProductId === input.externalProductId;
        const sameSku = input.sku && product.sku === input.sku;
        const sameUrl = product.canonicalUrl === input.canonicalUrl;

        if (input.externalProductId && product.externalProductId) return Boolean(sameExternalId);
        if (input.sku && product.sku) return Boolean(sameSku);
        return sameUrl;
      });

      if (existing) {
        existing.name = input.name;
        existing.retailerName = input.retailerName;
        existing.storeHost = input.storeHost;
        existing.canonicalUrl = input.canonicalUrl;
        existing.monitoringStatus = "active";
        if (input.externalProductId) {
          existing.externalProductId = input.externalProductId;
        }
        if (input.sku) {
          existing.sku = input.sku;
        }
        if (input.imageUrl) {
          existing.imageUrl = input.imageUrl;
        }

        return clone(existing);
      }

      const product: ProductRecord = {
        id: createId("prod"),
        retailerId: input.retailerId,
        retailerName: input.retailerName,
        storeHost: input.storeHost,
        name: input.name,
        canonicalUrl: input.canonicalUrl,
        firstSeenAt: input.seenAt,
        monitoringStatus: "active",
      };

      if (input.externalProductId) {
        product.externalProductId = input.externalProductId;
      }
      if (input.sku) {
        product.sku = input.sku;
      }
      if (input.imageUrl) {
        product.imageUrl = input.imageUrl;
      }

      state.products.push(product);
      return clone(product);
    });
  }

  async createPurchase(input: PurchaseCreateInput): Promise<PurchaseRecord> {
    return this.mutate((state) => {
      const purchase: PurchaseRecord = {
        id: createId("pur"),
        protectionStatus: "active",
        ...input,
      };

      state.purchases.push(purchase);
      return clone(purchase);
    });
  }

  async findPurchaseByFingerprint(
    fingerprint: PurchaseFingerprint,
  ): Promise<PurchaseRecord | null> {
    const state = await this.read();
    const purchase =
      state.purchases.find((candidate) => {
        const sameCore =
          candidate.userId === fingerprint.userId &&
          candidate.retailerId === fingerprint.retailerId &&
          candidate.productId === fingerprint.productId &&
          candidate.purchasedAt === fingerprint.purchasedAt;

        if (!sameCore) {
          return false;
        }

        if (fingerprint.orderReference) {
          return candidate.orderReference === fingerprint.orderReference;
        }

        return !candidate.orderReference;
      }) ?? null;

    return clone(purchase);
  }

  async listProductsForMonitoring(): Promise<ProductRecord[]> {
    const state = await this.read();
    const activeProductIds = new Set(
      state.purchases
        .filter(
          (purchase) =>
            purchase.protectionStatus === "active" &&
            isMonitoringEnabled(state, purchase.userId),
        )
        .map((purchase) => purchase.productId),
    );
    return clone(state.products.filter((product) => activeProductIds.has(product.id)));
  }

  async listProductsByIds(productIds: string[]): Promise<ProductRecord[]> {
    const state = await this.read();
    const ids = new Set(productIds);
    return clone(state.products.filter((product) => ids.has(product.id)));
  }

  async getMonitoringPreference(userId: string): Promise<UserMonitoringPreference> {
    const state = await this.read();
    return clone(
      state.monitoringPreferences.find((preference) => preference.userId === userId) ?? {
        userId,
        enabled: true,
        updatedAt: new Date(0).toISOString(),
      },
    );
  }

  async setMonitoringEnabled(
    userId: string,
    enabled: boolean,
    updatedAt: string,
  ): Promise<UserMonitoringPreference> {
    return this.mutate((state) => {
      return clone(writeMonitoringPreference(state, userId, enabled, updatedAt));
    });
  }

  async recordPriceObservation(
    input: PriceObservationCreateInput,
  ): Promise<PriceObservationRecord> {
    return this.mutate((state) => {
      const existing = state.observations.find(
        (observation) =>
          observation.productId === input.productId &&
          observation.observedAt === input.observedAt &&
          observation.price.amountMinor === input.price.amountMinor &&
          observation.price.currency === input.price.currency &&
          observation.availability === input.availability &&
          observation.sourceUrl === input.sourceUrl,
      );

      if (existing) {
        return clone(existing);
      }

      const observation: PriceObservationRecord = {
        id: createId("obs"),
        ...input,
      };

      state.observations.push(observation);

      const product = state.products.find((candidate) => candidate.id === input.productId);
      if (product) {
        product.lastCheckedAt = input.observedAt;
        if (input.availability === "out_of_stock") {
          product.monitoringStatus = "unavailable";
        } else {
          product.monitoringStatus = "active";
        }
      }

      return clone(observation);
    });
  }

  async findLatestObservationForProduct(
    productId: string,
  ): Promise<PriceObservationRecord | null> {
    const state = await this.read();
    const observation =
      state.observations
        .filter((candidate) => candidate.productId === productId)
        .sort((left, right) => right.observedAt.localeCompare(left.observedAt))[0] ?? null;

    return clone(observation);
  }

  async listActivePurchasesForProduct(productId: string): Promise<PurchaseRecord[]> {
    const state = await this.read();
    return clone(
      state.purchases.filter(
        (purchase) =>
          purchase.productId === productId &&
          purchase.protectionStatus === "active" &&
          isMonitoringEnabled(state, purchase.userId),
      ),
    );
  }

  async findOpenOpportunityForPurchase(
    purchaseId: string,
  ): Promise<OpportunityRecord | null> {
    const state = await this.read();
    const opportunity =
      state.opportunities.find(
        (candidate) =>
          candidate.purchaseId === purchaseId &&
          (candidate.status === "open" || candidate.status === "viewed"),
      ) ?? null;

    return clone(opportunity);
  }

  async createOpportunity(input: OpportunityCreateInput): Promise<OpportunityRecord> {
    return this.mutate((state) => {
      const opportunity: OpportunityRecord = {
        id: createId("opp"),
        status: "open",
        ...input,
      };

      state.opportunities.push(opportunity);
      return clone(opportunity);
    });
  }

  async updateOpportunity(input: OpportunityUpdateInput): Promise<OpportunityRecord | null> {
    return this.mutate((state) => {
      const opportunity =
        state.opportunities.find(
          (candidate) => candidate.id === input.opportunityId && candidate.userId === input.userId,
        ) ?? null;

      if (!opportunity) {
        return null;
      }

      opportunity.priceObservationId = input.priceObservationId;
      opportunity.currentPrice = input.currentPrice;
      opportunity.potentialSaving = input.potentialSaving;
      opportunity.title = input.title;
      opportunity.guidance = input.guidance;
      opportunity.claimUrl = input.claimUrl;
      opportunity.claimBy = input.claimBy;
      opportunity.statusUpdatedAt = input.statusUpdatedAt;

      return clone(opportunity);
    });
  }

  async findOpportunityByIdForUser(
    opportunityId: string,
    userId: string,
  ): Promise<OpportunityRecord | null> {
    const state = await this.read();
    const opportunity =
      state.opportunities.find(
        (candidate) => candidate.id === opportunityId && candidate.userId === userId,
      ) ?? null;

    return clone(opportunity);
  }

  async updateOpportunityStatus(
    opportunityId: string,
    userId: string,
    status: OpportunityStatus,
    statusUpdatedAt: string,
  ): Promise<OpportunityRecord | null> {
    return this.mutate((state) => {
      const opportunity =
        state.opportunities.find(
          (candidate) => candidate.id === opportunityId && candidate.userId === userId,
        ) ?? null;

      if (!opportunity) {
        return null;
      }

      opportunity.status = status;
      opportunity.statusUpdatedAt = statusUpdatedAt;
      return clone(opportunity);
    });
  }

  async listPurchasesForUser(userId: string): Promise<PurchaseRecord[]> {
    const state = await this.read();
    return clone(state.purchases.filter((purchase) => purchase.userId === userId));
  }

  async updatePurchaseDetailsForUser(
    purchaseId: string,
    userId: string,
    input: PurchaseDetailsUpdateInput,
  ): Promise<PurchaseRecord | null> {
    return this.mutate((state) => {
      const purchase =
        state.purchases.find(
          (candidate) => candidate.id === purchaseId && candidate.userId === userId,
        ) ?? null;

      if (!purchase) {
        return null;
      }

      purchase.pricePaid = input.pricePaid;
      if (input.orderTotalPaid) purchase.orderTotalPaid = input.orderTotalPaid;
      purchase.quantity = input.quantity;
      purchase.productName = input.productName;
      purchase.productUrl = input.productUrl;
      purchase.captureMethod = input.captureMethod;
      purchase.captureConfidence = input.captureConfidence;
      return clone(purchase);
    });
  }

  async deletePurchaseForUser(purchaseId: string, userId: string): Promise<boolean> {
    return this.mutate((state) => {
      const purchaseIndex = state.purchases.findIndex(
        (purchase) => purchase.id === purchaseId && purchase.userId === userId,
      );

      if (purchaseIndex === -1) {
        return false;
      }

      const [purchase] = state.purchases.splice(purchaseIndex, 1);
      if (!purchase) {
        return false;
      }

      state.opportunities = state.opportunities.filter(
        (opportunity) => opportunity.purchaseId !== purchaseId,
      );
      state.activityEvents = state.activityEvents.filter(
        (event) => event.purchaseId !== purchaseId,
      );

      if (!state.purchases.some((candidate) => candidate.productId === purchase.productId)) {
        state.products = state.products.filter((product) => product.id !== purchase.productId);
        state.observations = state.observations.filter(
          (observation) => observation.productId !== purchase.productId,
        );
      }

      return true;
    });
  }

  async listOpportunitiesForUser(userId: string): Promise<OpportunityRecord[]> {
    const state = await this.read();
    return clone(
      state.opportunities.filter((opportunity) => opportunity.userId === userId),
    );
  }

  async listLatestObservationsByProductIds(productIds: string[]): Promise<LatestObservation[]> {
    const state = await this.read();

    return productIds.flatMap((productId) => {
      const observation = state.observations
        .filter((candidate) => candidate.productId === productId)
        .sort((left, right) => right.observedAt.localeCompare(left.observedAt))[0];

      return observation ? [{ productId, observation: clone(observation) }] : [];
    });
  }

  async listPriceObservationsByProductIds(
    productIds: string[],
    limitPerProduct = 60,
  ): Promise<PriceObservationRecord[]> {
    const state = await this.read();
    const requested = new Set(productIds);
    const byProduct = new Map<string, PriceObservationRecord[]>();
    for (const observation of state.observations) {
      if (!requested.has(observation.productId)) continue;
      const history = byProduct.get(observation.productId) ?? [];
      history.push(observation);
      byProduct.set(observation.productId, history);
    }
    return [...byProduct.values()].flatMap((history) =>
      history
        .sort((left, right) => left.observedAt.localeCompare(right.observedAt))
        .slice(-Math.max(1, limitPerProduct))
        .map((observation) => clone(observation)),
    );
  }

  async recordActivityEvent(
    input: ActivityEventCreateInput,
  ): Promise<ActivityEventWriteResult> {
    return this.mutate((state) => {
      if (input.dedupeKey) {
        const existing = state.activityEvents.find(
          (event) => event.dedupeKey === input.dedupeKey,
        );

        if (existing) {
          return { event: clone(existing), created: false };
        }
      }

      const event: ActivityEventRecord = {
        id: createId("evt"),
        ...input,
        metadata: input.metadata ?? {},
      };

      state.activityEvents.push(event);
      return { event: clone(event), created: true };
    });
  }

  async listActivityEventsForPurchases(
    purchaseIds: string[],
    limitPerPurchase = 10,
  ): Promise<ActivityEventRecord[]> {
    const state = await this.read();

    return clone(
      purchaseIds.flatMap((purchaseId) =>
        state.activityEvents
          .filter((event) => event.purchaseId === purchaseId)
          .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
          .slice(0, limitPerPurchase),
      ),
    );
  }

  protected async mutate<T>(mutator: (state: StoreState) => T): Promise<T> {
    const operation = this.queue.then(async () => {
      const state = await this.read();
      const result = mutator(state);
      await this.write(state);
      return result;
    });

    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );

    return operation;
  }

  protected async read(): Promise<StoreState> {
    try {
      const contents = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(contents) as StoreState;

      return {
        products: parsed.products ?? [],
        purchases: parsed.purchases ?? [],
        observations: parsed.observations ?? [],
        opportunities: parsed.opportunities ?? [],
        activityEvents: parsed.activityEvents ?? [],
        monitoringPreferences: parsed.monitoringPreferences ?? [],
        savedWatches: parsed.savedWatches ?? [],
      };
    } catch (error) {
      if (isMissingFileError(error)) {
        return clone(emptyStore);
      }

      throw error;
    }
  }

  private async write(state: StoreState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.filePath);
  }
}
