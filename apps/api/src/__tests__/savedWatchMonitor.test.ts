import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTracerServer } from '../tracerServer';
import { FileTracerRepository } from '../repositories/fileTracerRepository';
import { runSavedWatchCycle } from '../savedWatchMonitor';

const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'tracer-saved-watch-'));
  directories.push(dir);
  return new FileTracerRepository(join(dir, 'state.json'));
}

const item = {
  id: 'joggers', name: 'Brushed-inside joggers', retailer: 'H&M', retailerId: 'store_www2-hm-com',
  canonicalUrl: 'https://www2.hm.com/en_gb/productpage.1342704001.html',
  savedAt: '2026-12-05T09:00:00.000Z', savedPrice: { amountMinor: 1499, currency: 'GBP' }, status: 'saved' as const,
};

describe('off-device saved-item monitoring', () => {
  it('syncs a watch list, checks a drop without Chrome, and removes deleted items', async () => {
    const store = repository();
    const checked: string[] = [];
    const fetcher = { fetchCurrentPrice: async (product: { canonicalUrl: string; retailerId: string }) => {
      checked.push(product.canonicalUrl);
      return { retailerId: product.retailerId, productUrl: product.canonicalUrl,
        productName: 'Black Brushed-inside joggers for kids',
        price: { amountMinor: 1299, currency: 'GBP' }, observedAt: '2026-12-06T07:00:00.000Z', availability: 'in_stock' as const };
    } };
    const app = await createTracerServer({
      config: { port: 0, dataFile: ':memory:', devUserId: 'user_1', enableDevAuth: true, enableDevEndpoints: false, cronSecret: 'test-cron' },
      repository: store, savedPriceFetcher: fetcher,
    });
    const headers = { 'x-tracer-user-id': 'user_1' };
    try {
      expect((await app.inject({ method: 'PUT', url: '/api/saved-watchlist', headers,
        payload: { monitoringEnabled: true, items: [item] } })).statusCode).toBe(200);
      const unauthorized = await app.inject({ method: 'GET', url: '/api/cron/saved' });
      expect(unauthorized.statusCode).toBe(401);
      const checkedResponse = await app.inject({ method: 'GET', url: '/api/cron/saved',
        headers: { authorization: 'Bearer test-cron' } });
      expect(checkedResponse.json().summary).toEqual({ checked: 1, succeeded: 1, failed: 0 });
      expect(checked).toEqual([item.canonicalUrl]);
      const saved = (await app.inject({ method: 'GET', url: '/api/saved-watchlist', headers })).json().items;
      expect(saved[0]).toMatchObject({ currentPrice: { amountMinor: 1299, currency: 'GBP' }, monitoringStatus: 'price_dropped' });
      expect(saved[0].userId).toBeUndefined();
      expect((await app.inject({ method: 'GET', url: '/api/cron/saved', headers: { authorization: 'Bearer test-cron' } })).json().summary.checked).toBe(0);
      await app.inject({ method: 'PUT', url: '/api/saved-watchlist', headers,
        payload: { monitoringEnabled: true, items: [] } });
      expect((await store.listSavedWatches('user_1'))).toEqual([]);
    } finally { await app.close(); }
  });

  it('rejects another product and preserves the last verified price', async () => {
    const store = repository();
    await store.replaceSavedWatches('user_1', [item]);
    const wrong = { fetchCurrentPrice: async () => ({ retailerId: item.retailerId,
      productUrl: 'https://www2.hm.com/en_gb/productpage.9999999001.html', productName: item.name,
      price: { amountMinor: 100, currency: 'GBP' }, observedAt: '2026-12-06T07:00:00.000Z', availability: 'in_stock' as const }) };
    expect(await runSavedWatchCycle(store, wrong, '2026-12-06T07:00:00.000Z'))
      .toEqual({ checked: 1, succeeded: 0, failed: 1 });
    expect((await store.listSavedWatches('user_1'))[0]).toMatchObject({
      savedPrice: item.savedPrice, monitoringStatus: 'unavailable',
    });
    expect((await store.listSavedWatches('user_1'))[0]?.currentPrice).toBeUndefined();
  });

  it('works through more than 24 due items without checking any item twice within 24 hours', async () => {
    const store = repository();
    const items = Array.from({ length: 25 }, (_, index) => ({
      ...item,
      id: `joggers-${index}`,
      canonicalUrl: `https://www2.hm.com/en_gb/productpage.${1342704001 + index}.html`,
    }));
    await store.replaceSavedWatches('user_1', items);
    const checked: string[] = [];
    const fetcher = { fetchCurrentPrice: async (product: { canonicalUrl: string; retailerId: string }) => {
      checked.push(product.canonicalUrl);
      return { retailerId: product.retailerId, productUrl: product.canonicalUrl,
        productName: item.name, price: item.savedPrice,
        observedAt: '2026-12-09T09:00:00.000Z', availability: 'in_stock' as const };
    } };
    const start = Date.parse('2026-12-09T09:00:00.000Z');
    const counts = [];
    for (let run = 0; run < 6; run += 1) {
      counts.push((await runSavedWatchCycle(store, fetcher, new Date(start + run * 15 * 60_000).toISOString())).checked);
    }
    expect(counts).toEqual([6, 6, 6, 6, 1, 0]);
    expect(new Set(checked).size).toBe(25);
    expect((await runSavedWatchCycle(store, fetcher, new Date(start + 24 * 60 * 60_000).toISOString())).checked).toBe(6);
  });
});
