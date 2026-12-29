import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import type { SavedItem } from '@tracer/core';
import { CollectionsView } from '../src/collectionsView';
import { WatchlistRepository } from '../src/watchlistRepository';
import { collectionMessage } from '../src/collectionsMessages';
import type { CollectionsSnapshot } from '../src/collections';

const items: SavedItem[] = [
  { id: 'shoes', name: 'Blue shoes', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example/products/shoes', savedAt: '2026-12-01T12:00:00Z', status: 'saved', currentPrice: { amountMinor: 1999, currency: 'BRL' }, monitoringStatus: 'out_of_stock' },
  { id: 'dress', name: 'Evening dress', retailer: 'Another shop', retailerId: 'another', canonicalUrl: 'https://other.example/products/dress', savedAt: '2026-12-02T12:00:00Z', status: 'saved' },
];
const flush = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup() {
  const { document, window } = parseHTML('<html><body><main id="app"><div class="items-heading"><h1>Your items</h1></div><button id="saved"></button><button id="collections"></button><button id="protected"></button><span id="count"></span><div><div id="list"></div></div></main></body></html>');
  vi.stubGlobal('document', document);
  const data: Record<string, unknown> = { tracerWatchlistV1: structuredClone(items) };
  const repository = new WatchlistRepository({ get: async key => structuredClone({ [key]: data[key] }), set: async value => { Object.assign(data, structuredClone(value)); } });
  const app = document.getElementById('app')!;
  const list = document.getElementById('list')!;
  let enabled = true;
  const request = vi.fn(async (action: string, payload: Record<string, unknown> = {}) => collectionMessage(repository, { type: `TRACER_COLLECTIONS_${action}`, ...payload }));
  const watchlist = vi.fn(async (action: string, payload: Record<string, unknown> = {}): Promise<unknown> => {
    if (action === 'REMOVE') await repository.remove(String(payload.id));
    return undefined;
  });
  const view = new CollectionsView({ app, list, count: document.getElementById('count')!, savedTab: document.getElementById('saved')! as HTMLButtonElement, collectionsTab: document.getElementById('collections')! as HTMLButtonElement, protectedTab: document.getElementById('protected')! as HTMLButtonElement,
    request: <T>(action: string, payload?: Record<string, unknown>) => request(action, payload) as Promise<T>,
    watchlist: <T>(action: string, payload?: Record<string, unknown>) => watchlist(action, payload) as Promise<T>,
    showItems: () => { app.dataset.screen = 'items'; }, renderProduct: (row, item) => { row.append(Object.assign(document.createElement('strong'), { textContent: item.name })); }, displayItem: item => item, updateCount: vi.fn(), monitoringEnabled: () => enabled,
  });
  const click = (label: string, scope: ParentNode = document) => {
    const target = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label);
    if (!target) throw new Error(`Missing button ${label}`);
    target.click();
  };
  const submit = async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await flush(); };
  const check = (id: string, checked: boolean) => {
    const checkbox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(node => node.value === id)!;
    checkbox.checked = checked; checkbox.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  return { document, window, view, repository, request, watchlist, list, app, click, submit, check, disableMonitoring: () => { enabled = false; } };
}

describe('collections UI workflows', () => {
  it('types a collection name once when opened and leaves the full name accessible', async () => {
    const h = setup();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await h.repository.createCollection('School outfits');
    await h.view.showCollections();
    vi.useFakeTimers();
    h.document.querySelector<HTMLButtonElement>('.collection-card')!.click();
    await flush();
    const heading = h.document.querySelector<HTMLElement>('.items-heading h1')!;
    expect(heading.textContent).toBe('');
    expect(heading.getAttribute('aria-label')).toBe('School outfits');
    vi.advanceTimersByTime(300);
    expect(heading.textContent?.length).toBeGreaterThan(0);
    expect(heading.textContent).not.toBe('School outfits');
    h.view.refresh(); await flush();
    vi.advanceTimersByTime(1200);
    expect(heading.textContent).toBe('School outfits');
    expect(heading.classList.contains('collection-title-typing')).toBe(false);
    expect(heading.hasAttribute('aria-label')).toBe(false);
  });

  it('creates a collection, cancels without writing and displays inline validation', async () => {
    const h = setup(); await h.view.showCollections();
    expect(h.list.textContent).toContain('Start a collection');
    h.click('New collection'); await h.submit();
    expect(h.document.querySelector('[role="alert"]')?.textContent).toContain('Enter a collection name');
    expect(h.app.inert).toBe(true);
    (h.document.getElementById('collectionName') as HTMLInputElement).value = 'School outfits';
    await h.submit();
    expect(h.document.querySelector('.items-heading h1')?.textContent).toBe('School outfits');
    expect(h.app.inert).toBe(false);
    await h.view.showCollections(); h.click('New collection'); h.click('Cancel');
    expect((await h.repository.snapshotCollections()).collections).toHaveLength(1);
  });
  it('chooses items across searches, opens a group, removes from it and keeps Saved', async () => {
    const h = setup(); const group = await h.repository.createCollection('Outfits'); await h.view.showCollections();
    h.document.querySelector<HTMLButtonElement>('.collection-card')!.click(); await flush();
    h.click('Add items'); h.check('shoes', true);
    const search = h.document.querySelector<HTMLInputElement>('.collection-search')!;
    search.value = 'dress'; search.dispatchEvent(new h.window.Event('input'));
    h.check('dress', true); await h.submit();
    expect(h.list.querySelectorAll('.saved-row')).toHaveLength(2);
    expect((await h.repository.snapshotCollections()).collections[0]?.itemIds).toEqual(['shoes', 'dress']);
    h.click('Remove'); await flush();
    expect((await h.repository.snapshotCollections()).collections[0]?.itemIds).toHaveLength(1);
    expect(await h.repository.list()).toHaveLength(2);
    expect(h.view.back()).toBe(true); await flush();
    expect(h.list.textContent).toContain('Outfits');
    expect(group.id).toBe((await h.repository.snapshotCollections()).collections[0]?.id);
  });
  it('assigns a Saved item to several collections and can create a new group in the picker', async () => {
    const h = setup(); const a = await h.repository.createCollection('Shoes'); await h.view.showSaved(false);
    h.click('Organise');
    const input = h.document.querySelector<HTMLInputElement>('.collection-inline-create input')!;
    input.value = 'School outfits'; h.click('Create'); await flush();
    h.check(a.id, true); await h.submit();
    const snapshot = await h.repository.snapshotCollections();
    expect(snapshot.collections).toHaveLength(2);
    expect(snapshot.collections.every(group => group.itemIds.length === 1)).toBe(true);
    expect(h.list.querySelector<HTMLButtonElement>('.collection-item-action-organise')?.title).toContain('2 collections');
    expect(snapshot.items).toHaveLength(2);
  });
  it('renames and deletes a folder with an explicit keep-items confirmation', async () => {
    const h = setup(); const group = await h.repository.createCollection('Shoes'); await h.repository.setCollectionItems(group.id, ['shoes']); await h.view.showCollections();
    h.document.querySelector<HTMLButtonElement>('.collection-card')!.click(); await flush();
    h.click('Rename'); (h.document.getElementById('collectionName') as HTMLInputElement).value = 'Trainers'; await h.submit();
    expect(h.document.querySelector('.items-heading h1')?.textContent).toBe('Trainers');
    h.click('Delete'); expect(h.document.querySelector('.collection-dialog-description')?.textContent).toContain('Every item stays in Saved');
    await h.submit();
    expect((await h.repository.snapshotCollections()).collections).toEqual([]);
    expect(await h.repository.list()).toHaveLength(2);
  });
  it('removes a Saved item from all groups and preserves the rest', async () => {
    const h = setup(); const group = await h.repository.createCollection('Shoes'); await h.repository.setCollectionItems(group.id, ['dress']);
    await h.view.showSaved(false); h.click('Remove'); await flush();
    expect((await h.repository.snapshotCollections()).collections[0]?.itemIds).toEqual([]);
    expect((await h.repository.list()).map(item => item.id)).toEqual(['shoes']);
  });
  it('keeps errors and chosen items visible if a save fails', async () => {
    const h = setup(); const group = await h.repository.createCollection('Shoes'); await h.view.showCollections();
    h.document.querySelector<HTMLButtonElement>('.collection-card')!.click(); await flush();
    h.click('Add items'); h.check('shoes', true);
    h.request.mockRejectedValueOnce(new Error('Storage full. Try again.'));
    await h.submit();
    expect(h.document.querySelector('[role="alert"]')?.textContent).toContain('Storage full');
    expect(h.document.querySelector<HTMLInputElement>('input[value="shoes"]')?.checked).toBe(true);
    expect((await h.repository.snapshotCollections()).collections[0]?.itemIds).toEqual([]);
    await h.submit();
    expect((await h.repository.snapshotCollections()).collections[0]?.id).toBe(group.id);
    expect((await h.repository.snapshotCollections()).collections[0]?.itemIds).toEqual(['shoes']);
  });
  it('displays unsafe-looking names as text, without interpreting markup', async () => {
    const h = setup(); await h.repository.createCollection('<img src=x onerror=alert(1)>'); await h.view.showCollections();
    expect(h.list.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(h.list.querySelector('img')).toBeNull();
  });
  it('does not reset scroll when monitoring finishes and does not monitor once per collection', async () => {
    const h = setup(); let finish!: () => void;
    h.watchlist.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(undefined); }));
    await h.view.showSaved(); h.list.scrollTop = 180;
    finish(); await flush();
    expect(h.list.scrollTop).toBe(180);
    expect(h.watchlist).toHaveBeenCalledTimes(1);
    await h.view.showCollections();
    expect(h.watchlist).toHaveBeenCalledTimes(1);
  });
  it('honours paused monitoring and retains empty folders after clearing Saved', async () => {
    const h = setup(); await h.repository.createCollection('Shoes'); h.disableMonitoring();
    await h.view.showSaved(); expect(h.watchlist).not.toHaveBeenCalled();
    await h.repository.clearSaved(); await h.view.showCollections();
    expect(h.list.textContent).toContain('Shoes'); expect(h.list.textContent).toContain('0 items');
  });
  it('discards late responses after changing tabs or leaving the screen', async () => {
    const h = setup(); let finish!: (snapshot: CollectionsSnapshot) => void;
    h.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = h.view.showSaved(false);
    await h.view.showCollections(); finish({ items, collections: [] }); await first;
    expect(h.list.textContent).toContain('Start a collection');
    h.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const late = h.view.showSaved(false); h.view.leave();
    finish({ items, collections: [] }); await late;
    expect(h.list.querySelector('.saved-row')).toBeNull();
  });
  it('does not overwrite an open picker when a background refresh arrives', async () => {
    const h = setup(); await h.repository.createCollection('Shoes'); await h.view.showSaved(false);
    h.click('Organise'); const modal = h.document.querySelector('[role="dialog"]');
    h.view.refresh(); await flush();
    expect(h.document.querySelector('[role="dialog"]')).toBe(modal);
    h.click('Cancel'); await flush(); expect(h.document.querySelector('[role="dialog"]')).toBeNull();
  });
  it('returns to the collection list if the open group was deleted elsewhere', async () => {
    const h = setup(); const group = await h.repository.createCollection('Shoes'); await h.view.showCollections();
    h.document.querySelector<HTMLButtonElement>('.collection-card')!.click(); await flush();
    await h.repository.deleteCollection(group.id); h.view.refresh(); await flush();
    expect(h.list.textContent).toContain('Start a collection');
  });
  it('does not reopen the list if a dialog save resolves after leaving the screen', async () => {
    const h = setup(); await h.view.showCollections(); h.click('New collection');
    let finish!: (value: unknown) => void;
    h.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    (h.document.getElementById('collectionName') as HTMLInputElement).value = 'Shoes';
    const submitted = h.submit();
    h.view.leave();
    const calls = h.request.mock.calls.length;
    finish({}); await submitted;
    expect(h.request).toHaveBeenCalledTimes(calls);
    expect(h.document.querySelector('[role="dialog"]')).toBeNull();
    expect(h.app.inert).toBe(false);
  });
});
