import { expect, it, vi } from 'vitest';
import { gbp, type SavedItem } from '@tracer/core';
import { clearSavedWatches, createSyncQueue, syncSavedItems } from '../src/savedSync';
import { WatchlistRepository, watchlistKey } from '../src/watchlistRepository';

const item: SavedItem = {
  id: 'a', status: 'saved', retailer: 'Shop', retailerId: 'shop', name: 'Shirt',
  canonicalUrl: 'https://shop.example/products/shirt', savedPrice: gbp(2000),
  savedAt: '2025-01-01T00:00:00Z', imageUrl: 'https://shop.example/photo.jpg',
  currentPrice: gbp(2000), monitoringStatus: 'watching',
};
const drop = { ...item, currentPrice: gbp(1400), lastCheckedAt: '2025-01-02T00:00:00Z' };

function setup(initial: unknown = [item]) {
  const data = { [watchlistKey]: initial };
  const set = vi.fn(async value => { Object.assign(data, value); });
  const repository = new WatchlistRepository({ get: async () => structuredClone(data), set });
  const createNotification = vi.fn(async () => {});
  const sync = (send: (body: string) => Promise<unknown>) => syncSavedItems(repository, true, send, {
    getPriceDropAlertsEnabled: async () => true, createNotification,
  });
  return { repository, set, createNotification, sync };
}

it('keeps verified prices during transport failures and rejects malformed replies', async () => {
  const { sync, set } = setup();
  await expect(sync(async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  await expect(sync(async () => ({}))).rejects.toThrow('invalid data');
  await sync(async () => ({ items: [null, { ...drop, currentPrice: { amountMinor: 10, currency: 'EUR' } }] }));
  expect(set).not.toHaveBeenCalled();
});

it('persists prices in one batch and retries only failed notifications on replay', async () => {
  const { sync, repository, set, createNotification } = setup([item, { ...item, id: 'b' }]);
  createNotification.mockRejectedValueOnce(new Error('busy'));
  const send = async (body: string) => {
    expect(body).not.toContain('imageUrl');
    expect(body).not.toContain('lastNotifiedPrice');
    return { items: [drop, { ...drop, id: 'b', currentPrice: gbp(2200) }] };
  };
  await sync(send);
  expect(set).toHaveBeenCalledTimes(1);
  expect((await repository.list()).map(entry => entry.currentPrice?.amountMinor)).toEqual([1400, 2200]);
  await sync(send);
  await sync(send);
  expect(createNotification).toHaveBeenCalledTimes(2);
  expect(set).toHaveBeenCalledTimes(2);
  expect((await repository.list())[0]?.lastNotifiedPrice).toEqual(gbp(1400));
});

it('does not resurrect a removed item or notify from an obsolete check', async () => {
  const { sync, repository, createNotification } = setup();
  await sync(async () => {
    await repository.remove(item.id);
    return { items: [drop] };
  });
  expect(await repository.list()).toEqual([]);
  expect(createNotification).not.toHaveBeenCalled();
});

it('applies a failed attempt only to its own item and only if newer', async () => {
  const { sync, repository } = setup([drop, { ...drop, id: 'b' }]);
  await sync(async () => ({ items: [
    { ...item, monitoringStatus: 'unavailable', lastAttemptedAt: item.savedAt },
    { ...item, id: 'b', monitoringStatus: 'unavailable', lastAttemptedAt: '2025-01-03T00:00:00Z' },
  ] }));
  expect((await repository.list()).map(entry => entry.monitoringStatus)).toEqual(['watching', 'unavailable']);
});

it('never replaces remote watches with an empty list when local storage is unreadable', async () => {
  const { sync } = setup({ unknownVersion: true });
  const send = vi.fn();
  await expect(sync(send)).rejects.toThrow('could not be read');
  expect(send).not.toHaveBeenCalled();
});

it('coalesces bursts behind an in-flight failure and accepts later syncs', async () => {
  const run = vi.fn(async () => {}).mockRejectedValueOnce(new Error('offline'));
  const enqueue = createSyncQueue(run);
  const first = enqueue();
  const next = Array.from({ length: 30 }, enqueue);
  await expect(first).rejects.toThrow('offline');
  await Promise.all(next);
  expect(run).toHaveBeenCalledTimes(2);
  await enqueue();
  expect(run).toHaveBeenCalledTimes(3);
});

it('discards replies after a pause and rejects future failure times', async () => {
  const { sync, repository, createNotification, set } = setup();
  await syncSavedItems(repository, true, async () => ({ items: [drop] }), {
    getPriceDropAlertsEnabled: async () => true, createNotification,
  }, async () => false);
  await sync(async () => ({ items: [{
    ...item, monitoringStatus: 'unavailable', lastAttemptedAt: '2099-01-01T00:00:00Z',
  }] }));
  expect(createNotification).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
});

it('requires explicit stock evidence before notifying on a previously unavailable variant', async () => {
  const { sync, repository, createNotification } = setup([{ ...item, monitoringStatus: 'out_of_stock' }]);
  await sync(async () => ({ items: [drop] }));
  expect((await repository.list())[0]?.monitoringStatus).toBe('out_of_stock');
  expect(createNotification).not.toHaveBeenCalled();
  await sync(async () => ({ items: [{ ...drop, availability: 'in_stock', lastCheckedAt: '2025-01-03T00:00:00Z' }] }));
  expect(createNotification).toHaveBeenCalledOnce();
});


it.each([true, false])('removes saved watches while preserving the monitoring preference %s', async enabled => {
  const send = vi.fn(async (body: string) => {
    expect(JSON.parse(body)).toEqual({ monitoringEnabled: enabled, items: [] });
    return { items: [] };
  });
  await clearSavedWatches(enabled, send);
  expect(send).toHaveBeenCalledTimes(1);
});

it('requires a confirmed empty list to finish a deletion', async () => {
  await expect(clearSavedWatches(true, async () => ({ items: [drop] }))).rejects.toThrow('not confirmed');
  await expect(clearSavedWatches(true, async () => ({}))).rejects.toThrow('not confirmed');
  await expect(clearSavedWatches(true, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
});
