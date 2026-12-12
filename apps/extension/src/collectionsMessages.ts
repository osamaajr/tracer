import type { WatchlistRepository } from './watchlistRepository';

/** Shared by the real worker and integration harness; no second storage writer. */
export function collectionMessage(repository: WatchlistRepository, message: Record<string, unknown>): Promise<unknown> | null {
  switch (message.type) {
    case 'TRACER_COLLECTIONS_SNAPSHOT': return repository.snapshotCollections();
    case 'TRACER_COLLECTIONS_CREATE': return repository.createCollection(message.name);
    case 'TRACER_COLLECTIONS_RENAME': return repository.renameCollection(message.id, message.name);
    case 'TRACER_COLLECTIONS_DELETE': return repository.deleteCollection(message.id);
    case 'TRACER_COLLECTIONS_SET_ITEMS': return repository.setCollectionItems(message.id, message.itemIds);
    case 'TRACER_COLLECTIONS_SET_MEMBERSHIPS': return repository.setItemCollections(message.id, message.collectionIds);
    case 'TRACER_COLLECTIONS_REMOVE_ITEM': return repository.removeCollectionItem(message.id, message.itemId);
    default: return null;
  }
}
