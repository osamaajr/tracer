import { sameSavedUrl } from '@tracer/core';
import { normalizeSavedUrl, savedMatchesPurchase, type SavedItem, type SavedProduct, type PurchaseDraft, type PurchaseRecord, type ProductRecord } from '@tracer/core';
import { assertUniqueCollectionName, collectionLimit, collectionName, collectionsKey, collectionStorage, pruneCollectionItems, readCollections, uniqueIds, type CollectionsSnapshot, type ItemCollection } from './collections';

export const watchlistKey = 'tracerWatchlistV1';
type MonitoringUpdate = {
  savedPrice?: NonNullable<SavedItem['savedPrice']>;
  currentPrice?: NonNullable<SavedItem['currentPrice']>;
  priceDropAmount?: SavedItem['priceDropAmount'] | undefined;
  priceDropPercent?: SavedItem['priceDropPercent'] | undefined;
  monitoringStatus?: NonNullable<SavedItem['monitoringStatus']>;
  lastCheckedAt?: NonNullable<SavedItem['lastCheckedAt']>;
  lastNotifiedPrice?: SavedItem['lastNotifiedPrice'] | undefined;
  availability?: NonNullable<SavedItem['availability']>;
};
interface Storage {
  get(key: string): Promise<Record<string, unknown>>;
  set(value: Record<string, unknown>): Promise<void>;
}
/** One background-owned writer serializes read/modify/write operations across popups. */
export class WatchlistRepository {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private storage: Storage) {}
  private mutate<T>(fn: (items: SavedItem[]) => Promise<T>): Promise<T> {
    const task = this.queue.then(async () => fn(await this.all()));
    this.queue = task.catch(() => undefined);
    return task;
  }
  async all(): Promise<SavedItem[]> {
    const data = await this.storage.get(watchlistKey);
    const value = data[watchlistKey];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(item => !item || typeof item.id !== 'string' ||
        !['saved', 'protected'].includes(item.status))) {
      throw new Error('Saved items could not be read. The original data has been kept.');
    }
    return value as SavedItem[];
  }
  async list(): Promise<SavedItem[]> {
    await this.queue;
    return (await this.all()).filter(item => item.status === 'saved');
  }
  private async collections(items: SavedItem[]): Promise<ItemCollection[]> {
    const data = await this.storage.get(collectionsKey);
    return pruneCollectionItems(readCollections(data[collectionsKey]), items);
  }
  snapshotCollections(): Promise<CollectionsSnapshot> {
    return this.mutate(async items => ({ items: items.filter(item => item.status === 'saved'), collections: await this.collections(items) }));
  }
  createCollection(value: unknown): Promise<ItemCollection> {
    return this.mutate(async items => {
      const name = collectionName(value);
      const collections = await this.collections(items);
      assertUniqueCollectionName(name, collections);
      if (collections.length >= collectionLimit) throw new Error(`You can create up to ${collectionLimit} collections.`);
      const now = new Date().toISOString();
      const collection = { id: crypto.randomUUID(), name, itemIds: [], createdAt: now, updatedAt: now };
      await this.storage.set(collectionStorage([...collections, collection]));
      return collection;
    });
  }
  renameCollection(id: unknown, value: unknown): Promise<void> {
    return this.mutate(async items => {
      const name = collectionName(value);
      const collections = await this.collections(items);
      if (!collections.some(item => item.id === id)) throw new Error('This collection no longer exists.');
      assertUniqueCollectionName(name, collections, String(id));
      await this.storage.set(collectionStorage(collections.map(item => item.id === id ? { ...item, name, updatedAt: new Date().toISOString() } : item)));
    });
  }
  deleteCollection(id: unknown): Promise<void> {
    return this.mutate(async items => {
      const collections = await this.collections(items);
      if (typeof id !== 'string' || !collections.some(item => item.id === id)) throw new Error('This collection no longer exists.');
      await this.storage.set(collectionStorage(collections.filter(item => item.id !== id)));
    });
  }
  setCollectionItems(id: unknown, values: unknown): Promise<void> {
    return this.mutate(async items => {
      const itemIds = uniqueIds(values);
      const collections = await this.collections(items);
      if (!collections.some(item => item.id === id)) throw new Error('This collection no longer exists.');
      const savedIds = new Set(items.filter(item => item.status === 'saved').map(item => item.id));
      if (itemIds.some(itemId => !savedIds.has(itemId))) throw new Error('An item was removed from Saved. Reopen the item picker.');
      await this.storage.set(collectionStorage(collections.map(item => item.id === id ? { ...item, itemIds, updatedAt: new Date().toISOString() } : item)));
    });
  }
  setItemCollections(id: unknown, values: unknown): Promise<void> {
    return this.mutate(async items => {
      const ids = uniqueIds(values);
      if (!items.some(item => item.id === id && item.status === 'saved')) throw new Error('This item is no longer in Saved.');
      const collections = await this.collections(items);
      if (ids.some(collectionId => !collections.some(item => item.id === collectionId))) throw new Error('A collection was removed. Reopen the collection picker.');
      await this.storage.set(collectionStorage(collections.map(collection => ({
        ...collection,
        itemIds: ids.includes(collection.id) ? [...new Set([...collection.itemIds, String(id)])] : collection.itemIds.filter(itemId => itemId !== id),
        updatedAt: new Date().toISOString(),
      }))));
    });
  }
  removeCollectionItem(id: unknown, itemId: unknown): Promise<void> {
    return this.mutate(async items => {
      const collections = await this.collections(items);
      if (!collections.some(item => item.id === id)) throw new Error('This collection no longer exists.');
      if (typeof itemId !== 'string') throw new Error('Choose a saved item.');
      await this.storage.set(collectionStorage(collections.map(item => item.id === id ? { ...item, itemIds: item.itemIds.filter(value => value !== itemId), updatedAt: new Date().toISOString() } : item)));
    });
  }
  private async removalStorage(items: SavedItem[]): Promise<Record<string, unknown>> {
    const stored = await this.storage.get(collectionsKey);
    // Legacy storage doesn't gain a collections key just from removing a product.
    // An unreadable collections store must not cause Saved deletions to corrupt it.
    const extra = stored[collectionsKey] === undefined ? {} : collectionStorage(pruneCollectionItems(readCollections(stored[collectionsKey]), items));
    return { [watchlistKey]: items, ...extra };
  }
  save(product: SavedProduct): Promise<{item: SavedItem; duplicate: boolean}> {
    return this.mutate(async items => {
      const canonicalUrl = normalizeSavedUrl(product.canonicalUrl);
      if (!product.name?.trim() || product.name.length > 300) throw new Error('A product name is required.');
      const existing = items.find(item => item.status === 'saved' && sameSavedUrl(item.canonicalUrl, canonicalUrl));
      if (existing) {
        if (!existing.savedPrice && product.savedPrice) {
          const availability = product.availability && product.availability !== 'unknown' ? product.availability : existing.availability ?? 'unknown';
          const updated: SavedItem = {...existing, savedPrice: product.savedPrice, currentPrice: product.savedPrice, availability, monitoringStatus: availability === 'out_of_stock' ? 'out_of_stock' : 'watching', lastCheckedAt: new Date().toISOString()};
          await this.storage.set({[watchlistKey]: items.map(item => item.id === existing.id ? updated : item)});
          return {item: updated, duplicate: true};
        }
        return {item: existing, duplicate: true};
      }
      const savedAt = new Date().toISOString();
      const item: SavedItem = {...product, availability: product.availability ?? 'unknown', canonicalUrl, name: product.name.trim(), id: crypto.randomUUID(), savedAt, status: 'saved', ...(product.savedPrice ? {currentPrice: product.savedPrice, lastCheckedAt: savedAt} : {}), monitoringStatus: product.availability === 'out_of_stock' ? 'out_of_stock' : product.savedPrice ? 'watching' : 'unavailable'};
      await this.storage.set({[watchlistKey]: [...items, item]});
      return {item, duplicate: false};
    });
  }
  remove(id: string): Promise<void> {
    return this.mutate(async items => { await this.storage.set(await this.removalStorage(items.filter(item => item.id !== id || item.status !== 'saved'))); });
  }
  clearSaved(): Promise<void> {
    return this.mutate(async items => {
      await this.storage.set(await this.removalStorage(items.filter(item => item.status !== 'saved')));
    });
  }
  /** Re-read under the writer queue so a network reply cannot undo local edits. */
  reconcileSaved(transform: (item: SavedItem) => SavedItem): Promise<void> {
    return this.mutate(async items => {
      const next = items.map(item => item.status === 'saved' ? transform(item) : item);
      if (next.some((item, index) => item !== items[index])) {
        await this.storage.set({ [watchlistKey]: next });
      }
    });
  }
  updateMonitoring(id: string, update: MonitoringUpdate): Promise<SavedItem | null> {
    return this.mutate(async items => {
      const index = items.findIndex(item => item.id === id && item.status === 'saved');
      if (index < 0) return null;
      const existing = items[index];
      if (!existing) return null;
      const {priceDropAmount, priceDropPercent, lastNotifiedPrice, ...definedUpdate} = update;
      const next: SavedItem = {...existing, ...definedUpdate};
      if ('priceDropAmount' in update) {
        if (priceDropAmount === undefined) delete next.priceDropAmount;
        else next.priceDropAmount = priceDropAmount;
      }
      if ('priceDropPercent' in update) {
        if (priceDropPercent === undefined) delete next.priceDropPercent;
        else next.priceDropPercent = priceDropPercent;
      }
      if ('lastNotifiedPrice' in update) {
        if (lastNotifiedPrice === undefined) delete next.lastNotifiedPrice;
        else next.lastNotifiedPrice = lastNotifiedPrice;
      }
      const all = [...items];
      all[index] = next;
      await this.storage.set({[watchlistKey]: all});
      return next;
    });
  }
  connect(draft: Pick<PurchaseDraft, "retailerId" | "storeHost" | "lineItems">, protectionId: string): Promise<void> {
    return this.mutate(async items => {
      const next = items.map(item => item.status === 'saved' && draft.lineItems.some(line => savedMatchesPurchase(item, draft, line))
        ? {...item, status: 'protected' as const, protectionId, protectedAt: new Date().toISOString()} : item);
      await this.storage.set({[watchlistKey]: next});
    });
  }
}


export interface AcceptedProtectionResponse {
  accepted?: Array<{purchase?: PurchaseRecord; product?: ProductRecord}>;
}

/** Optional reconciliation cannot turn a successful protection into a failure. */
export async function connectAcceptedSavedItems(repository: WatchlistRepository, body: AcceptedProtectionResponse): Promise<void> {
  for (const accepted of body.accepted ?? []) {
    const purchase = accepted.purchase;
    if (!purchase?.id || !purchase.productUrl) continue;
    await repository.connect({
      retailerId: purchase.retailerId,
      storeHost: purchase.storeHost,
      lineItems: [{
        productName: purchase.productName,
        productUrl: purchase.productUrl,
        pricePaid: purchase.pricePaid,
        quantity: purchase.quantity,
        ...(purchase.externalProductId ? {externalProductId: purchase.externalProductId} : {}),
        ...(accepted.product?.sku ? {sku: accepted.product.sku} : {}),
      }],
    }, purchase.id).catch(() => undefined);
  }
}
