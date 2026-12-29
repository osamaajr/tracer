import { exhaustedQuota } from "./databaseQuota";
import { normalizeSavedUrl, type PriceFetcher, type ProductRecord } from '@tracer/core';
import { FileTracerRepository } from './repositories/fileTracerRepository';
import type { StoredSavedWatch } from './repositories/fileStore';

/** Checks saved items on the server, independently of Chrome and open tabs. */
export async function runSavedWatchCycle(
  repository: FileTracerRepository,
  priceFetcher: PriceFetcher,
  now = new Date().toISOString(),
): Promise<{ checked: number; succeeded: number; failed: number }> {
  // Claim before the network request so overlapping cron invocations do not
  // make duplicate paid requests. The oldest attempts are claimed first.
  // Keep each invocation within the function timeout. The schedule runs every
  // 15 minutes and claims the next oldest due watches on its next run.
  const queue = await repository.claimSavedWatches(now, 6);
  let succeeded = 0;
  let failed = 0;
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    while (queue.length) {
      const watch = queue.shift();
      if (!watch) break;
      try {
        const snapshot = await priceFetcher.fetchCurrentPrice(toProductRecord(watch));
        validateSavedSnapshot(watch, snapshot);
        const baseline = watch.savedPrice ?? snapshot.price;
        const amountMinor = Math.max(0, baseline.amountMinor - snapshot.price.amountMinor);
        await repository.updateSavedWatch(watch.userId, watch.id, watch.canonicalUrl, {
          savedPrice: baseline,
          currentPrice: snapshot.price,
          availability: snapshot.availability,
          monitoringStatus: snapshot.availability === 'out_of_stock' ? 'out_of_stock' : amountMinor > 0 ? 'price_dropped' : 'watching',
          priceDropAmount: amountMinor > 0 ? { amountMinor, currency: baseline.currency } : undefined,
          priceDropPercent: amountMinor > 0 ? Math.round(amountMinor * 10_000 / baseline.amountMinor) / 100 : undefined,
          lastCheckedAt: snapshot.observedAt,
        });
        succeeded += 1;
      } catch (error) {
        if (exhaustedQuota(error)) throw error;
        // Never turn an unverified page into a price or erase the last price.
        await repository.updateSavedWatch(watch.userId, watch.id, watch.canonicalUrl, {
          monitoringStatus: watch.monitoringStatus === 'out_of_stock' ? 'out_of_stock' : 'unavailable',
        });
        failed += 1;
      }
    }
  });
  await Promise.all(workers);
  return { checked: succeeded + failed, succeeded, failed };
}

function toProductRecord(watch: StoredSavedWatch): ProductRecord {
  return {
    id: watch.id,
    retailerId: watch.retailerId,
    retailerName: watch.retailer,
    storeHost: new URL(watch.canonicalUrl).hostname,
    name: watch.name,
    canonicalUrl: watch.canonicalUrl,
    firstSeenAt: watch.savedAt,
    monitoringStatus: 'active',
    ...(watch.sku ? { sku: watch.sku } : {}),
    ...(watch.externalProductId ? { externalProductId: watch.externalProductId } : {}),
  };
}

function validateSavedSnapshot(watch: StoredSavedWatch, snapshot: Awaited<ReturnType<PriceFetcher['fetchCurrentPrice']>>): void {
  if (snapshot.retailerId !== watch.retailerId || snapshot.price.amountMinor <= 0 ||
      !Number.isSafeInteger(snapshot.price.amountMinor) ||
      (watch.savedPrice && snapshot.price.currency !== watch.savedPrice.currency)) {
    throw new Error('Saved product price or retailer did not match');
  }
  if (normalizeSavedUrl(snapshot.productUrl) !== normalizeSavedUrl(watch.canonicalUrl)) {
    throw new Error('Saved product URL did not match');
  }
  if (watch.sku && snapshot.sku && watch.sku !== snapshot.sku) throw new Error('Saved product SKU did not match');
  if (watch.externalProductId && snapshot.externalProductId && watch.externalProductId !== snapshot.externalProductId) {
    throw new Error('Saved product identifier did not match');
  }
  const wanted = words(watch.name);
  const found = words(snapshot.productName);
  const overlap = wanted.filter(word => found.includes(word)).length;
  const stableArticle = /(^|\.)hm\.com$/i.test(new URL(watch.canonicalUrl).hostname)
    && /\/productpage\.\d+\.html$/i.test(new URL(watch.canonicalUrl).pathname);
  if (!stableArticle && !(watch.sku && snapshot.sku && watch.sku === snapshot.sku) &&
      (wanted.length === 0 || found.length === 0 || overlap / wanted.length < 0.75 || overlap / found.length < 0.65)) {
    throw new Error('Saved product name did not match');
  }
  if (watch.savedPrice && watch.savedPrice.amountMinor - snapshot.price.amountMinor >= 2_000 &&
      snapshot.price.amountMinor * 10 < watch.savedPrice.amountMinor) {
    throw new Error('Saved product price failed the sanity check');
  }
  if (!Number.isFinite(Date.parse(snapshot.observedAt))) throw new Error('Invalid observation time');
}

function words(name: string): string[] {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
}
