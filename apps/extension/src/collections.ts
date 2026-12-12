import type { SavedItem } from '@tracer/core';

export const collectionsKey = 'tracerCollectionsV1';
export const collectionNameLimit = 60;
export const collectionLimit = 100;

export interface ItemCollection {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CollectionsSnapshot {
  items: SavedItem[];
  collections: ItemCollection[];
}

export function collectionName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a collection name.');
  const name = value.replace(/\s+/gu, ' ').trim();
  if (!name) throw new Error('Enter a collection name.');
  if (name.length > collectionNameLimit) throw new Error(`Keep the name to ${collectionNameLimit} characters.`);
  if (/[\p{Cc}\p{Cf}]/u.test(name)) throw new Error('Use a name without hidden characters.');
  return name;
}

export function assertUniqueCollectionName(name: string, collections: ItemCollection[], exceptId?: string): void {
  if (collections.some(item => item.id !== exceptId && item.name.toLocaleLowerCase('en') === name.toLocaleLowerCase('en'))) {
    throw new Error('You already have a collection with that name.');
  }
}

export function uniqueIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200)) {
    throw new Error('Choose valid saved items or collections.');
  }
  return [...new Set(value as string[])];
}

/** Fail closed on corrupt/future storage rather than overwriting someone's groups. */
export function readCollections(value: unknown): ItemCollection[] {
  if (value === undefined) return [];
  const stored = value as { version?: unknown; collections?: unknown } | null;
  if (!stored || stored.version !== 1 || !Array.isArray(stored.collections)) {
    throw new Error('Collections could not be read. Your saved data has been kept.');
  }
  const ids = new Set<string>();
  const collections: ItemCollection[] = stored.collections.map((entry: unknown) => {
    const item = entry as Partial<ItemCollection> | null;
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
        typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt)) ||
        typeof item.updatedAt !== 'string' || !Number.isFinite(Date.parse(item.updatedAt))) {
      throw new Error('Collections could not be read. Your saved data has been kept.');
    }
    ids.add(item.id);
    return { id: item.id, name: collectionName(item.name), itemIds: uniqueIds(item.itemIds), createdAt: item.createdAt, updatedAt: item.updatedAt };
  });
  return collections;
}

export function pruneCollectionItems(collections: ItemCollection[], items: SavedItem[]): ItemCollection[] {
  const savedIds = new Set(items.filter(item => item.status === 'saved').map(item => item.id));
  return collections.map(collection => ({ ...collection, itemIds: collection.itemIds.filter(id => savedIds.has(id)) }));
}

export function collectionStorage(collections: ItemCollection[]): Record<string, unknown> {
  return { [collectionsKey]: { version: 1, collections } };
}
