import { describe, expect, it } from 'vitest';
import type { SavedItem, SavedProduct } from '@tracer/core';
import { WatchlistRepository, watchlistKey } from '../src/watchlistRepository';
import { collectionLimit, collectionsKey, collectionStorage } from '../src/collections';
import { collectionMessage } from '../src/collectionsMessages';

const product: SavedProduct = { name: 'Blue shoes', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example/products/shoes', savedPrice: { amountMinor: 1999, currency: 'BRL' } };
function setup(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  let failNext = false;
  const storage = {
    get: async (key: string) => structuredClone({ [key]: data[key] }),
    set: async (values: Record<string, unknown>) => { if (failNext) { failNext = false; throw new Error('disk full'); } Object.assign(data, structuredClone(values)); },
  };
  const repository = new WatchlistRepository(storage);
  return { data, repository, storage, fail: () => { failNext = true; } };
}

describe('collections persistence and lifecycle', () => {
  it('reads legacy Saved without changing data or creating collections', async () => {
    const { repository, data } = setup({ tracerPendingPurchases: [{ id: 'legacy' }], tracerUserId: 'private-id' });
    await repository.save(product);
    const before = structuredClone(data);
    expect(await repository.snapshotCollections()).toMatchObject({ items: [expect.objectContaining({ name: product.name })], collections: [] });
    expect(data).toEqual(before);
  });
  it('persists groups, keeps one item in several and survives reload with prices unchanged', async () => {
    const { repository, storage } = setup();
    const { item } = await repository.save(product);
    const first = await repository.createCollection('  School   outfits  ');
    const second = await repository.createCollection('Shoes');
    await repository.setItemCollections(item.id, [first.id, second.id, first.id]);
    const snapshot = await new WatchlistRepository(storage).snapshotCollections();
    expect(snapshot.collections.map(group => group.itemIds)).toEqual([[item.id], [item.id]]);
    expect(snapshot.collections[0]?.name).toBe('School outfits');
    expect(snapshot.items).toEqual([item]);
    expect(snapshot.items[0]?.savedPrice?.currency).toBe('BRL');
  });
  it('renames without altering IDs, membership or saved products', async () => {
    const { repository } = setup(); const { item } = await repository.save(product);
    const group = await repository.createCollection('Shoes');
    await repository.setCollectionItems(group.id, [item.id]);
    await repository.renameCollection(group.id, 'Trainers');
    expect((await repository.snapshotCollections()).collections[0]).toMatchObject({ id: group.id, name: 'Trainers', itemIds: [item.id], createdAt: group.createdAt });
    expect(await repository.list()).toEqual([item]);
  });
  it('deletes a collection while preserving Saved, other groups and purchase records', async () => {
    const legacy = { tracerPendingPurchases: [{ id: 'protected' }], tracerPurchasePriceChecksV1: { protected: 42 } };
    const { repository, data } = setup(legacy); const { item } = await repository.save(product);
    const first = await repository.createCollection('Shoes'); const second = await repository.createCollection('School');
    await repository.setItemCollections(item.id, [first.id, second.id]);
    await repository.deleteCollection(first.id);
    expect(await repository.list()).toEqual([item]);
    expect((await repository.snapshotCollections()).collections).toEqual([expect.objectContaining({ id: second.id, itemIds: [item.id] })]);
    expect(data).toMatchObject(legacy);
  });
  it('removes membership in one group without removing the saved item or other memberships', async () => {
    const { repository } = setup(); const { item } = await repository.save(product);
    const a = await repository.createCollection('A'); const b = await repository.createCollection('B');
    await repository.setItemCollections(item.id, [a.id, b.id]);
    await repository.removeCollectionItem(a.id, item.id);
    expect((await repository.snapshotCollections()).collections.map(group => group.itemIds)).toEqual([[], [item.id]]);
    expect(await repository.list()).toEqual([item]);
  });
  it('removes a saved item from every group atomically and keeps empty folders', async () => {
    const { repository, data } = setup(); const { item } = await repository.save(product);
    const a = await repository.createCollection('A'); const b = await repository.createCollection('B');
    await repository.setItemCollections(item.id, [a.id, b.id]); await repository.remove(item.id);
    expect((await repository.snapshotCollections()).collections.map(group => group.itemIds)).toEqual([[], []]);
    expect(data[watchlistKey]).toEqual([]);
  });
  it('clears Saved and memberships but preserves protected watchlist entries and folders', async () => {
    const protectedItem: SavedItem = { ...product, id: 'old-protected', status: 'protected', savedAt: new Date().toISOString(), protectionId: 'purchase' };
    const { repository } = setup({ [watchlistKey]: [protectedItem] });
    const { item } = await repository.save(product); const group = await repository.createCollection('School');
    await repository.setCollectionItems(group.id, [item.id]); await repository.clearSaved();
    expect(await repository.all()).toEqual([protectedItem]);
    expect((await repository.snapshotCollections()).collections).toEqual([expect.objectContaining({ id: group.id, itemIds: [] })]);
  });
  it('does not resurrect membership if an item is saved again after removal', async () => {
    const { repository } = setup(); const { item } = await repository.save(product); const group = await repository.createCollection('Shoes');
    await repository.setCollectionItems(group.id, [item.id]); await repository.remove(item.id);
    const next = await repository.save(product);
    expect(next.item.id).not.toBe(item.id);
    expect((await repository.snapshotCollections()).collections[0]?.itemIds).toEqual([]);
  });
});

describe('collections validation, failures and races', () => {
  it.each(['', '   ', 'x'.repeat(61), '\u200bHidden'])('rejects invalid name %j without writing', async name => {
    const { repository, data } = setup();
    await expect(repository.createCollection(name)).rejects.toThrow();
    expect(data).toEqual({});
  });
  it('rejects case/whitespace duplicates on create and rename but allows an unchanged name', async () => {
    const { repository } = setup(); const first = await repository.createCollection('School outfits'); const second = await repository.createCollection('Shoes');
    await expect(repository.createCollection(' school  OUTFITS ')).rejects.toThrow('already');
    await expect(repository.renameCollection(second.id, 'school outfits')).rejects.toThrow('already');
    await expect(repository.renameCollection(first.id, 'SCHOOL OUTFITS')).resolves.toBeUndefined();
  });
  it('enforces the collection limit without losing existing groups', async () => {
    const groups = Array.from({ length: collectionLimit }, (_, n) => ({ id: String(n), name: `Group ${n}`, itemIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
    const { repository } = setup(collectionStorage(groups));
    await expect(repository.createCollection('Another')).rejects.toThrow(String(collectionLimit));
    expect((await repository.snapshotCollections()).collections).toHaveLength(collectionLimit);
  });
  it('validates item and collection IDs, rejects stale/removed items and malformed lists', async () => {
    const { repository } = setup(); const group = await repository.createCollection('Shoes');
    await expect(repository.setCollectionItems(group.id, ['missing'])).rejects.toThrow('removed');
    await expect(repository.setCollectionItems(group.id, [1])).rejects.toThrow('valid');
    await expect(repository.setItemCollections('missing', [])).rejects.toThrow('no longer');
    const { item } = await repository.save(product);
    await expect(repository.setItemCollections(item.id, ['missing'])).rejects.toThrow('removed');
    await expect(repository.setCollectionItems('missing', [item.id])).rejects.toThrow('no longer');
    expect((await repository.snapshotCollections()).collections[0]?.itemIds).toEqual([]);
  });
  it('ignores orphan memberships in reads without mutating legacy records', async () => {
    const { repository, data } = setup(collectionStorage([{ id: 'group', name: 'Old', itemIds: ['removed'], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]));
    const before = structuredClone(data);
    expect((await repository.snapshotCollections()).collections[0]?.itemIds).toEqual([]);
    expect(data).toEqual(before);
  });
  it.each([{ version: 2, collections: [] }, { version: 1, collections: [{}] }])('does not overwrite unreadable/future metadata', async value => {
    const { repository, data } = setup({ [collectionsKey]: value });
    const before = structuredClone(data);
    await expect(repository.createCollection('New')).rejects.toThrow();
    await expect(repository.clearSaved()).rejects.toThrow();
    expect(data).toEqual(before);
  });
  it('serializes concurrent collection, saved and monitoring updates without lost data', async () => {
    const { repository } = setup(); const { item } = await repository.save(product); const group = await repository.createCollection('Shoes');
    const nextProduct = { ...product, name: 'Dress', canonicalUrl: 'https://shop.example/products/dress' };
    await Promise.all([repository.setCollectionItems(group.id, [item.id]), repository.updateMonitoring(item.id, { currentPrice: { amountMinor: 999, currency: 'BRL' }, monitoringStatus: 'price_dropped' }), repository.save(nextProduct), repository.renameCollection(group.id, 'Favourites')]);
    const snapshot = await repository.snapshotCollections();
    expect(snapshot.items).toHaveLength(2);
    expect(snapshot.items[0]?.currentPrice?.amountMinor).toBe(999);
    expect(snapshot.collections[0]).toMatchObject({ name: 'Favourites', itemIds: [item.id] });
  });
  it('does not lose unrelated memberships in concurrent item assignments', async () => {
    const { repository } = setup(); const a = await repository.save(product); const b = await repository.save({ ...product, canonicalUrl: 'https://shop.example/products/b' });
    const group = await repository.createCollection('Both');
    await Promise.all([repository.setItemCollections(a.item.id, [group.id]), repository.setItemCollections(b.item.id, [group.id])]);
    expect((await repository.snapshotCollections()).collections[0]?.itemIds).toEqual([a.item.id, b.item.id]);
  });
  it('recovers after a failed storage write with previous state intact', async () => {
    const { repository, fail } = setup(); const group = await repository.createCollection('Shoes');
    fail(); await expect(repository.renameCollection(group.id, 'New')).rejects.toThrow('disk full');
    expect((await repository.snapshotCollections()).collections[0]?.name).toBe('Shoes');
    await repository.renameCollection(group.id, 'Trainers');
    expect((await repository.snapshotCollections()).collections[0]?.name).toBe('Trainers');
  });
  it('routes collection messages through the repository and ignores unknown actions', async () => {
    const { repository } = setup();
    await collectionMessage(repository, { type: 'TRACER_COLLECTIONS_CREATE', name: 'Shoes' });
    expect(await collectionMessage(repository, { type: 'TRACER_COLLECTIONS_SNAPSHOT' })).toMatchObject({ collections: [{ name: 'Shoes' }] });
    expect(collectionMessage(repository, { type: 'TRACER_COLLECTIONS_UNKNOWN' })).toBeNull();
  });
});
