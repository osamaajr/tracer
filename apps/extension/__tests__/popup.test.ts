import { WatchlistRepository } from "../src/watchlistRepository";
import { collectionMessage } from '../src/collectionsMessages';
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gbp, type SavedProduct, type SavedItem } from "@tracer/core";

const popupPath = new URL("../popup.html", import.meta.url);
const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const popupTimers = new Set<ReturnType<typeof setTimeout>>();
const defaultTabUrl = 'https://store.example.com/orders/123';
interface PopupHarnessOptions {
  savedItems?: SavedItem[];
  listSavedItems?: (repository: WatchlistRepository) => Promise<SavedItem[]>;
  refreshSavedItems?: (repository: WatchlistRepository) => Promise<void>;
  savedProduct?: SavedProduct | null;
  imageCandidates?: string[];
  saveFailure?: boolean;

  savedProducts?: Array<SavedProduct | null>;
  dashboardBaseUrl?: string;
  preferencesGate?: Promise<void>;
  localValues?: Record<string, unknown>;
  pendingPurchases?: Array<Record<string, unknown>>;
  tabUrl?: string;
  capturedPageUrl?: string;
}

describe("extension popup", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-22T09:05:00.000Z"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const timer of popupTimers) clearTimeout(timer);
    popupTimers.clear();
    vi.restoreAllMocks();
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
    delete (globalThis as { chrome?: unknown }).chrome;
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { window?: unknown }).window;
    globalThis.fetch = originalFetch;
  });

  it('shows only Saved and Collections in the public popup without purchase scanning or sync', async () => {
    const harness = await setupPopup();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('empty');
    expect(text('collectionsTab')).toBe('Collections');
    expect(Array.from(document.querySelectorAll('.items-segments button'), button => button.textContent)).toEqual(['Saved', 'Collections']);
    expect(document.querySelector('#protectedTab, #clearPurchasesPill, #protectedItemsCta, #protect, #reviewPanel, .item-detail-screen')).toBeNull();
    expect(harness.app.textContent).not.toMatch(/purchas|protected|already bought|receipt/i);
    expect(harness.scanMessages()).toEqual([]);
    expect(harness.runtimeSendMessage.mock.calls.some(([message]) => message.type === 'TRACER_SYNC_OPPORTUNITIES')).toBe(false);
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(harness.dashboardRequests()).toEqual([]);
    element<HTMLButtonElement>('collectionsTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Start a collection');
    expect(text('itemsCount')).toBe('0 collections');
  });

  it('warns about a failed saved sync on the next open without changing consent', async () => {
    await setupPopup({ localValues: { tracerSavedSyncFailed: true, tracerSavedSyncChoice: 'allow' } });
    await flushPopup();
    expect(text('syncNotice')).toBe('Sync failed');
    expect(text('syncExplanation')).toContain('shop before buying');
    expect(element('savedSyncToggle').getAttribute('aria-checked')).toBe('true');
  });

  it('asks existing customers before the first server sync and lets them withdraw without losing items', async () => {
    const harness = await setupPopup({
      localValues: { tracerSavedSyncChoice: undefined },
      savedItems: [{ id:'bag', name:'Canvas bag', retailer:'Shop', retailerId:'shop',
        canonicalUrl:'https://shop.example/products/bag', monitoringStatus:'watching', savedPrice:gbp(3000), savedAt:'2026-12-01T12:00:00Z', status:'saved' }],
    });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(element('syncChoice').hasAttribute('open')).toBe(true);
    element<HTMLButtonElement>('keepSavedLocal').click();
    await flushPopup();
    expect(harness.localStorageSet).toHaveBeenCalledWith({ tracerSavedSyncChoice: 'local' });
    expect(text('itemsList')).toContain('Canvas bag');
    expect(text('itemsList')).toContain('Price watching is off');
    element<HTMLButtonElement>('savedSyncToggle').click();
    expect(element('syncChoice').hasAttribute('open')).toBe(true);
    element<HTMLButtonElement>('allowSavedSync').click();
    await flushPopup();
    expect(harness.localStorageSet).toHaveBeenCalledWith({ tracerSavedSyncChoice: 'allow' });
    expect(element('savedSyncToggle').getAttribute('aria-checked')).toBe('true');
    element<HTMLButtonElement>('savedSyncToggle').click();
    await flushPopup();
    expect(harness.localStorageSet).toHaveBeenCalledWith({ tracerSavedSyncChoice: 'removing' });
    expect(text('syncNotice')).toBe('Removal pending');
    expect(text('syncExplanation')).toContain('Checks may continue');
    expect(text('itemsList')).toContain('Canvas bag');
    // Simulate another local-only choice while the offline deletion is pending.
    harness.localStorageSet.mockClear();
    element<HTMLButtonElement>('savedSyncToggle').click();
    element<HTMLButtonElement>('keepSavedLocal').click();
    await flushPopup();
    expect(harness.localStorageSet).not.toHaveBeenCalledWith({ tracerSavedSyncChoice: 'local' });
    expect(element('syncChoice').hasAttribute('open')).toBe(false);
  });

  it('keeps existing Saved items available when switching to and from Collections', async () => {
    const savedItem = {
      id: 'existing-item', name: 'Existing jeans', retailer: 'Shop', retailerId: 'shop',
      canonicalUrl: 'https://shop.example/products/jeans', savedAt: '2026-12-01T12:00:00Z', status: 'saved' as const,
    };
    const harness = await setupPopup({ savedItems: [savedItem] });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click(); await flushPopup();
    expect(text('itemsList')).toContain('Existing jeans');
    element<HTMLButtonElement>('collectionsTab').click(); await flushPopup();
    expect(text('itemsList')).toContain('Start a collection');
    element<HTMLButtonElement>('savedTab').click(); await flushPopup();
    expect(text('itemsList')).toContain('Existing jeans');
    expect(harness.localStorageSet.mock.calls.some(([value]) =>
      'tracerWatchlistV1' in value && Array.isArray(value.tracerWatchlistV1) && value.tracerWatchlistV1.length === 0,
    )).toBe(false);
  });

  it('finishes the product check promptly on an ordinary page', async () => {
    const harness = await setupPopup({ tabUrl: 'https://example.com/articles/story' });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe('empty');
    expect(harness.productMessages()).toHaveLength(1);
    expect(harness.scanMessages()).toHaveLength(0);
  });

  it('retains the product save flow and keeps legacy purchases untouched', async () => {
    const product = { name: 'Blue shoes', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example/products/shoes', savedPrice: gbp(1999) };
    const legacy = [{ id: 'old-purchase' }];
    const harness = await setupPopup({ savedProduct: product, tabUrl: product.canonicalUrl, pendingPurchases: legacy });
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('watchlist');
    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();
    expect(text('watchHeading')).toBe('Saved.');
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Blue shoes');
    expect(text('itemsList')).toContain('Organise');
    expect(harness.localStorageSet.mock.calls.some(([values]) => 'tracerPendingPurchases' in values)).toBe(false);
    expect(harness.dashboardRequests()).toEqual([]);
  });

  it('returns from Settings to the selected collection and back to the collections list', async () => {
    const now = new Date().toISOString();
    const harness = await setupPopup({ localValues: { tracerCollectionsV1: { version: 1, collections: [{ id: 'shoes', name: 'Shoes', itemIds: [], createdAt: now, updatedAt: now }] } } });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click(); await flushPopup();
    element<HTMLButtonElement>('collectionsTab').click(); await flushPopup();
    (document.querySelector('.collection-card') as HTMLButtonElement).click(); await flushPopup();
    expect(document.querySelector('.items-heading h1')?.textContent).toBe('Shoes');
    harness.menuSettings.click(); await flushPopup();
    expect(harness.app.dataset.screen).toBe('settings');
    harness.popupBack.click(); await flushPopup();
    expect(document.querySelector('.items-heading h1')?.textContent).toBe('Shoes');
    harness.popupBack.click(); await flushPopup();
    expect(document.querySelector('.collection-card')?.textContent).toContain('Shoes');
    harness.popupBack.click(); await flushPopup();
    expect(harness.app.dataset.screen).toBe('empty');
  });

  it.each([
    "https://app.tracer.test",
    "https://app.tracer.test/",
    "https://app.tracer.test/dashboard?purchase=123#items",
    "http://127.0.0.1:5174",
  ])("opens Contact from the Help menu using %s", async (dashboardBaseUrl) => {
    const harness = await setupPopup({ dashboardBaseUrl });
    await flushPopup();
    const toggle = element<HTMLButtonElement>("menuToggle");
    toggle.click();
    expect(element("popupMenu").hidden).toBe(false);

    element<HTMLButtonElement>("menuHelp").click();
    await flushPopup();

    expect(harness.tabsCreate).toHaveBeenCalledExactlyOnceWith({
      url: new URL("/contact", dashboardBaseUrl).href,
    });
    expect(element("popupMenu").hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("waits for saved preferences before opening Help", async () => {
    let releasePreferences!: () => void;
    const preferencesGate = new Promise<void>((resolve) => { releasePreferences = resolve; });
    const harness = await setupPopup({
      dashboardBaseUrl: "https://app.tracer.test",
      preferencesGate,
    });
    element<HTMLButtonElement>("menuToggle").click();
    element<HTMLButtonElement>("menuHelp").click();
    expect(harness.tabsCreate).not.toHaveBeenCalled();

    releasePreferences();
    await flushPopup();
    expect(harness.tabsCreate).toHaveBeenCalledExactlyOnceWith({
      url: "https://app.tracer.test/contact",
    });
  });

  it('opens Saved from Your items, and restores the previous screen on Back', async () => {
    const harness = await setupPopup({
      savedItems: [{ id: 'lamp', name: 'Desk lamp', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example.com/products/lamp', savedAt: '2026-09-01T00:00:00Z', status: 'saved' }],
    });
    await flushPopup();
    const previousScreen = harness.app.dataset.screen;
    element<HTMLButtonElement>('menuToggle').click();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('items');
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(text('itemsList')).toContain('Desk lamp');
    expect(text('itemsList')).not.toContain('Sony');
    expect(element('popupMenu').hidden).toBe(true);
    expect(element('menuToggle').getAttribute('aria-expanded')).toBe('false');
    expect(harness.dashboardRequests()).toHaveLength(0);
    element<HTMLButtonElement>('menuToggle').click();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(text('itemsList')).toContain('Desk lamp');
    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe(previousScreen);
    expect(harness.tabsCreate).not.toHaveBeenCalled();
  });

  it('opens the empty Saved list from the menu without falling back to protected purchases', async () => {
    const harness = await setupPopup();
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(text('itemsList')).toContain('A place for your maybes.');
    expect(harness.dashboardRequests()).toHaveLength(0);
    expect(harness.tabsCreate).not.toHaveBeenCalled();
  });

  it("saves a product, shows confirmation, and returns to Saved", async () => {
    const harness = await setupPopup({
      savedProduct: {name:'Desk lamp',retailer:'shop.example.com',retailerId:'store_shop-example-com',canonicalUrl:'https://shop.example.com/products/lamp'},
      tabUrl:'https://shop.example.com/products/lamp',
    });
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('watchlist');
    expect(text('watchProduct')).toContain('Desk lamp');
    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();
    expect(text('watchHeading')).toBe('Saved.');
    expect(text('saveToTracer')).toBe('Saved');
    expect(element<HTMLButtonElement>('saveToTracer').dataset.status).toBe('saved');
    expect(harness.app.dataset.celebrate).toBe('true');
    expect(element('watchlistConfetti').children.length).toBeGreaterThan(0);
    expect(harness.protectMessages()).toHaveLength(0);
    element<HTMLButtonElement>('viewSaved').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Desk lamp');
    expect(text('itemsList')).not.toContain('Sony');
    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe('watchlist');
    expect(text('watchHeading')).toBe('Saved.');
    expect(element<HTMLButtonElement>('saveToTracer').disabled).toBe(true);
    element<HTMLButtonElement>('viewSaved').click();
    await flushPopup();
    element('itemsList').querySelector<HTMLButtonElement>('.collection-item-action-remove')!.click();
    await flushPopup();
    expect(text('itemsList')).toContain('A place for your maybes.');
    expect(harness.deleteRequests()).toHaveLength(0);
  });

  it("lets the user choose which detected product image is saved", async () => {
    const firstImage = 'https://shop.example.com/lamp-front.jpg';
    const secondImage = 'https://shop.example.com/lamp-side.jpg';
    const thirdImage = 'https://shop.example.com/lamp-room.jpg';
    const harness = await setupPopup({
      savedProduct: {
        name: 'Desk lamp',
        retailer: 'Shop',
        retailerId: 'store_shop-example-com',
        canonicalUrl: 'https://shop.example.com/products/lamp',
        imageUrl: firstImage,
      },
      imageCandidates: [firstImage, secondImage, thirdImage],

      tabUrl: 'https://shop.example.com/products/lamp',
    });
    await flushPopup();

    const productCard = element('watchProduct');
    expect(productCard.querySelectorAll('.saved-image-arrow')).toHaveLength(2);
    expect(productCard.querySelector('img')?.getAttribute('src')).toBe(firstImage);

    productCard.querySelector<HTMLButtonElement>('.saved-image-arrow--next')?.click();
    expect(productCard.querySelector('img')?.getAttribute('src')).toBe(secondImage);

    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();
    const saveMessage = harness.runtimeSendMessage.mock.calls
      .map(([message]) => message as {type:string; product?:SavedProduct})
      .find((message) => message.type === 'TRACER_WATCHLIST_SAVE');
    expect(saveMessage?.product?.imageUrl).toBe(secondImage);
    expect(productCard.querySelectorAll('.saved-image-arrow')).toHaveLength(0);
  });

  it('shows a sold-out saved item in red without price-drop styling or a green watching label', async () => {
    const harness = await setupPopup({ savedItems: [{
      id: 'beanie', name: 'Bershka Zoo york x bershka beanie in denim blue', retailer: 'ASOS', retailerId: 'store_asos-com',
      canonicalUrl: 'https://www.asos.com/bershka/beanie/prd/211870859', savedAt: '2026-09-01T00:00:00Z', status: 'saved',
      savedPrice: gbp(1999), currentPrice: gbp(1999), availability: 'out_of_stock', monitoringStatus: 'out_of_stock',
    }] });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    element<HTMLButtonElement>('savedTab').click();
    await flushPopup();
    const row = element('itemsList').querySelector('.saved-row')!;
    expect(row.textContent).toContain('● Out of stock');
    expect(row.textContent).not.toContain('Watching for price drops');
    expect(row.querySelector<HTMLElement>('.saved-monitoring-status')?.dataset.state).toBe('out_of_stock');
    expect((row as HTMLElement).dataset.alert).toBe('false');
    expect(harness.tabsCreate).not.toHaveBeenCalled();
  });

  it('refreshes stale stock in the saved list without opening a product tab', async () => {
    const harness = await setupPopup({ savedItems: [{
      id: 'beanie', name: 'Blue beanie', retailer: 'ASOS', retailerId: 'store_asos-com', canonicalUrl: 'https://www.asos.com/beanie/prd/1',
      savedAt: '2026-09-01T00:00:00Z', status: 'saved', savedPrice: gbp(1999), currentPrice: gbp(1999), monitoringStatus: 'watching',
    }], refreshSavedItems: async repository => { await repository.updateMonitoring('beanie', { availability: 'out_of_stock', monitoringStatus: 'out_of_stock' }); } });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    element<HTMLButtonElement>('savedTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('● Out of stock');
    expect(harness.tabsCreate).not.toHaveBeenCalled();
  });

  it('shows one sync warning and retains saved rows on connection errors', async () => {
    const harness = await setupPopup({ savedItems: [{
      id: 'beanie', name: 'Blue beanie', retailer: 'ASOS', retailerId: 'store_asos-com', canonicalUrl: 'https://www.asos.com/beanie/prd/1',
      savedAt: '2026-09-01T00:00:00Z', status: 'saved', savedPrice: gbp(1999), currentPrice: gbp(1999), monitoringStatus: 'watching',
    }], refreshSavedItems: async () => { throw new Error('offline'); } });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    element<HTMLButtonElement>('savedTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Blue beanie');
    expect(text('itemsList')).toContain('£19.99');
    expect(document.querySelector('.collections-notice')?.textContent).toContain('Couldn’t sync prices');
    expect(text('itemsList')).not.toContain('Unable to check price');
    expect(harness.tabsCreate).not.toHaveBeenCalled();
  });

  it('keeps the saved list at the same scroll position after background monitoring', async () => {
    let finishMonitoring!: () => void;
    const monitoringGate = new Promise<void>((resolve) => { finishMonitoring = resolve; });
    await setupPopup({
      savedItems: Array.from({ length: 8 }, (_, index) => ({
        id: `item-${index}`,
        name: `Saved item ${index}`,
        retailer: 'Shop',
        retailerId: 'shop',
        canonicalUrl: `https://shop.example.com/products/${index}`,
        savedAt: `2026-09-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
        status: 'saved' as const,
      })),
      refreshSavedItems: async () => { await monitoringGate; },
    });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();

    const list = element('itemsList');
    expect(list.querySelectorAll('.saved-row')).toHaveLength(8);
    list.scrollTop = 173;
    finishMonitoring();
    await flushPopup();

    expect(list.querySelectorAll('.saved-row')).toHaveLength(8);
    expect(list.scrollTop).toBe(173);
    expect(text('itemsCount')).toBe('8 items');
  });

  it('keeps the latest scroll position when a saved-list refresh resolves during scrolling', async () => {
    let finishMonitoring!: () => void;
    let finishList!: () => void;
    const monitoringGate = new Promise<void>((resolve) => { finishMonitoring = resolve; });
    const listGate = new Promise<void>((resolve) => { finishList = resolve; });
    let delayRefresh = false;
    await setupPopup({
      savedItems: Array.from({ length: 8 }, (_, index) => ({
        id: `item-${index}`,
        name: `Saved item ${index}`,
        retailer: 'Shop',
        retailerId: 'shop',
        canonicalUrl: `https://shop.example.com/products/${index}`,
        savedAt: `2026-09-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
        status: 'saved' as const,
      })),
      refreshSavedItems: async () => { await monitoringGate; delayRefresh = true; },
      listSavedItems: async repository => {
        if (delayRefresh) await listGate;
        return repository.list();
      },
    });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();

    const list = element('itemsList');
    list.scrollTop = 50;
    finishMonitoring();
    await flushPopup();
    list.scrollTop = 173;
    finishList();
    await flushPopup();

    expect(list.querySelectorAll('.saved-row')).toHaveLength(8);
    expect(list.scrollTop).toBe(173);
  });

  it('starts Saved at the top after leaving it and coming back', async () => {
    await setupPopup({
      savedItems: Array.from({ length: 8 }, (_, index) => ({
        id: `item-${index}`,
        name: `Saved item ${index}`,
        retailer: 'Shop',
        retailerId: 'shop',
        canonicalUrl: `https://shop.example.com/products/${index}`,
        savedAt: `2026-09-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
        status: 'saved' as const,
      })),
    });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();

    const list = element('itemsList');
    list.scrollTop = 173;
    element<HTMLButtonElement>('collectionsTab').click();
    await flushPopup();
    element<HTMLButtonElement>('savedTab').click();
    await flushPopup();

    expect(list.querySelectorAll('.saved-row')).toHaveLength(8);
    expect(list.scrollTop).toBe(0);
  });

  it('discards a product captured from a different page', async () => {
    const harness = await setupPopup({
      savedProduct:{name:'Lamp',retailer:'Shop',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},
      capturedPageUrl:'https://shop.example.com/products/lamp',
      tabUrl:'https://shop.example.com/audio',

    });
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('empty');
    expect(text('watchProduct')).not.toContain('Lamp');
  });

  it('does not save a stale product after the page navigates', async () => {
    const harness = await setupPopup({
      savedProduct:{name:'Lamp',retailer:'Shop',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},
      tabUrl:'https://shop.example.com/products/lamp',

    });
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('watchlist');
    harness.tabsGet.mockResolvedValue({id:1,url:'https://shop.example.com/audio'});
    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();
    expect(text('watchFeedback')).toContain('This page changed');
    expect(harness.runtimeSendMessage.mock.calls.some(([message]) => message.type === 'TRACER_WATCHLIST_SAVE')).toBe(false);
  });

  it("shows resized variants of the same product image only once", async () => {
    const frontImage = 'https://cdn.shop.example.com/lamp-front.jpg?width=1200&quality=90';
    const duplicateFrontImage = 'https://cdn.shop.example.com/lamp-front.jpg?quality=70&width=400';
    const sideImage = 'https://cdn.shop.example.com/lamp-side.jpg?width=1200';
    await setupPopup({
      savedProduct: {
        name: 'Desk lamp',
        retailer: 'Shop',
        retailerId: 'store_shop-example-com',
        canonicalUrl: 'https://shop.example.com/products/lamp',
        imageUrl: frontImage,
      },
      imageCandidates: [duplicateFrontImage, frontImage, sideImage],

      tabUrl: 'https://shop.example.com/products/lamp',
    });
    await flushPopup();

    const productCard = element('watchProduct');
    const next = productCard.querySelector<HTMLButtonElement>('.saved-image-arrow--next')!;
    expect(productCard.querySelector('img')?.getAttribute('src')).toBe(frontImage);
    next.click();
    expect(productCard.querySelector('img')?.getAttribute('src')).toBe(sideImage);
    productCard.querySelector<HTMLButtonElement>('.saved-image-arrow--next')!.click();
    expect(productCard.querySelector('img')?.getAttribute('src')).toBe(frontImage);
  });

  it("keeps a failed save retryable without falsely claiming success", async () => {
    const harness = await setupPopup({savedProduct:{name:'Lamp',retailer:'shop.example.com',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},saveFailure:true,tabUrl:'https://shop.example.com/products/lamp'});
    await flushPopup();
    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();
    expect(element<HTMLButtonElement>('saveToTracer').disabled).toBe(false);
    expect(text('watchFeedback')).toContain('Could not save');
    expect(harness.protectMessages()).toHaveLength(0);
  });

  it.each([
    'https://store.example.com/orders/123',
    'https://www.argos.co.uk/checkout/e8cd0ac7-67f9-4334-8157-304eac0011c6/delivery',
    'https://shop.example.com/cart',
    'https://shop.example.com/thank-you',
    'https://shop.example.com/receipt/abc',
  ])('does not inject scripts or record an order on %s', async (tabUrl) => {
    const harness = await setupPopup({tabUrl});
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('empty');
    expect(text('stateCopy')).toContain('Open Tracer on a product page');
    expect(harness.executeScript).not.toHaveBeenCalled();
    expect(harness.scanMessages()).toHaveLength(0);
    expect(harness.runtimeSendMessage.mock.calls.map(([message]) => message.type)).toEqual(['TRACER_WATCHLIST_LIST']);
    expect(harness.localStorageSet).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('prevents duplicate saves of an existing item', async () => {
    const product = {name: 'Lamp', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example.com/products/lamp'};
    await setupPopup({tabUrl: product.canonicalUrl, savedProduct: product, savedItems: [{...product, id:'lamp', savedAt:'2026-09-01T00:00:00Z', status:'saved'}]});
    await flushPopup();
    expect(text('watchHeading')).toBe('Already saved.');
    expect(element<HTMLButtonElement>('saveToTracer').disabled).toBe(true);
  });

  it("shows nothing to save on ordinary pages", async () => {
    const harness = await setupPopup({
      dashboardBaseUrl: "https://app.tracer.test",
      tabUrl: "https://example.com/articles/story",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("empty");
    expect(text("stateTitle")).toBe("Nothing to save here");
    expect(text("idleHeading")).toBe("Nothing to save here");
    element<HTMLButtonElement>("emptyContinueBrowsing").click();
    expect(window.close).toHaveBeenCalled();

    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe("items");
    expect(harness.tabsCreate).not.toHaveBeenCalled();

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("empty");

  });

  it("retries product extraction when the storefront is still rendering", async () => {
    const product: SavedProduct = {
      name: "Desk lamp",
      retailer: "Shop",
      retailerId: "store_shop-example-com",
      canonicalUrl: "https://shop.example.com/products/lamp",
    };
    const harness = await setupPopup({

      savedProducts: [null, product],
      tabUrl: "https://shop.example.com/products/lamp",
    });

    await wait(400);
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("watchlist");
    expect(text("watchProduct")).toContain("Desk lamp");
    expect(harness.productMessages()).toHaveLength(2);
  });

  it("opens settings, persists both switches, and returns to the previous view", async () => {
    const harness = await setupPopup();
    await flushPopup();

    harness.menuSettings.click();
    expect(harness.app.dataset.screen).toBe("settings");
    expect(harness.priceDropAlertsToggle.getAttribute("aria-checked")).toBe("true");
    expect(harness.monitoringToggle.getAttribute("aria-checked")).toBe("true");

    harness.priceDropAlertsToggle.click();
    harness.monitoringToggle.click();
    await flushPopup();

    expect(harness.storageSet).toHaveBeenCalledWith({ priceDropAlertsEnabled: false });
    expect(harness.storageSet).toHaveBeenCalledWith({ monitoringEnabled: false });

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("empty");
  });

  it("confirms before clearing saved items and leaves protected purchases alone", async () => {
    const harness = await setupPopup({
      savedProduct: {name:'Desk lamp',retailer:'shop.example.com',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},

      tabUrl:'https://shop.example.com/products/lamp',
    });
    await flushPopup();
    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();

    harness.menuSettings.click();
    harness.clearSavedItems.click();
    expect(harness.watchlistClearMessages()).toHaveLength(0);
    expect(harness.clearSavedPill.dataset.confirming).toBe('true');
    harness.confirmClearSaved.click();
    await flushPopup();

    expect(harness.watchlistClearMessages()).toHaveLength(1);
    expect(harness.deleteRequests()).toHaveLength(0);
    expect(harness.clearSavedPill.dataset.confirming).toBe('false');
    harness.popupBack.click();
    element<HTMLButtonElement>('viewSaved').click();
    await flushPopup();
    expect(text('itemsList')).toContain('A place for your maybes.');
  });

});

async function setupPopup(options: PopupHarnessOptions = {}) {
  const { window } = parseHTML(readFileSync(popupPath, "utf8"));
  vi.spyOn(window, "setTimeout").mockImplementation((...args: Parameters<typeof setTimeout>) => {
    const timer = originalSetTimeout(...args);
    popupTimers.add(timer);
    return timer;
  });
  const runtimeSendMessage = vi.fn((message: { type: string }) => {
    if (message.type.startsWith('TRACER_COLLECTIONS_')) {
      const task = collectionMessage(watchlist, message);
      return task?.then(result => ({ ok: true, result })).catch(error => ({ ok: false, error: error.message }));
    }
    if (message.type === "TRACER_WATCHLIST_SAVE") {
      if (options.saveFailure) return Promise.resolve({ok:false,error:'Could not save. Try again.'});
      return watchlist.save((message as {type:string; product:SavedProduct}).product).then(result => ({ok:true,result}));
    }
    if (message.type === "TRACER_WATCHLIST_LIST") return (options.listSavedItems?.(watchlist) ?? watchlist.list()).then(result => ({ok:true,result}));
    if (message.type === 'TRACER_WATCHLIST_MONITOR') return (options.refreshSavedItems?.(watchlist) ?? Promise.resolve()).then(() => ({ok:true}));
    if (message.type === "TRACER_WATCHLIST_REMOVE") return watchlist.remove((message as {type:string; id:string}).id).then(result => ({ok:true,result}));
    if (message.type === "TRACER_WATCHLIST_CLEAR") return watchlist.clearSaved().then(result => ({ok:true,result}));
    throw new Error('Unexpected message: ' + message.type);
  });
  const tabsCreate = vi.fn();
  const tabsGet = vi.fn(async () => ({ id: 1, url: options.tabUrl ?? defaultTabUrl }));
  const storageSet = vi.fn(async () => undefined);
  const localStore: Record<string, unknown> = {
    tracerUserId: "dev-user",
    tracerSavedSyncChoice: "allow",
    ...options.localValues,
    ...(options.savedItems ? { tracerWatchlistV1: structuredClone(options.savedItems) } : {}),
    ...(options.pendingPurchases ? { tracerPendingPurchases: options.pendingPurchases } : {}),
  };
  const localStorageSet = vi.fn(async (values: Record<string, unknown>) => {
    Object.assign(localStore, values);
  });
  const watchlist = new WatchlistRepository({get:async key => ({[key]:localStore[key]}),set:localStorageSet});
  const executeScript = vi.fn().mockResolvedValue([]);
  let savedProductIndex = 0;
  const tabSendMessage = vi.fn((_tabId: number, _message: unknown) => {
    if ((_message as {type:string}).type === 'TRACER_EXTRACT_SAVED_PRODUCT') {
      return Promise.resolve({
        pageUrl: options.capturedPageUrl ?? options.tabUrl ?? defaultTabUrl,
        product: options.savedProducts
          ? options.savedProducts[Math.min(savedProductIndex++, options.savedProducts.length - 1)] ?? null
          : options.savedProduct ?? null,
        imageCandidates: options.imageCandidates ?? [],
      });
    }
    throw new Error('Unexpected tab message');
  });
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    throw new Error(`Unexpected request: ${init?.method} ${input}`);
  });

  Object.assign(globalThis, {
    window,
    document: window.document,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    fetch: fetchMock,
    chrome: {
      runtime: {
        sendMessage: runtimeSendMessage,
        lastError: undefined,
      },
      scripting: {
        executeScript,
      },
      storage: {
        local: {
          get: vi.fn(async (key: string | string[]) => {
            const keys = Array.isArray(key) ? key : [key];
            return Object.fromEntries(keys.filter((item) => item in localStore).map((item) => [item, localStore[item]]));
          }),
          set: localStorageSet,
        },
        sync: {
          get: vi.fn(async (key: string | string[]) => {
            await options.preferencesGate;
            const keys = Array.isArray(key) ? key : [key];
            return {
              ...(keys.includes("dashboardBaseUrl") && options.dashboardBaseUrl
                ? { dashboardBaseUrl: options.dashboardBaseUrl }
                : {}),
            };
          }),
          set: storageSet,
        },
      },
      tabs: {
        get: tabsGet,
        query: vi.fn().mockResolvedValue([{ id: 1, url: options.tabUrl ?? defaultTabUrl }]),
        sendMessage: tabSendMessage,
        create: tabsCreate,
      },
    },
  });
  Object.assign(window, {
    close: vi.fn(),
  });

  const dialog = window.document.getElementById("syncChoice")!;
  Object.assign(dialog, {
    showModal() { dialog.setAttribute('open', ''); },
    close() { dialog.removeAttribute('open'); },
  });
  Object.defineProperty(dialog, 'open', { get: () => dialog.hasAttribute('open') });
  await import("../src/popup");

  return {
    app: element("app"),
    popupBack: element<HTMLButtonElement>("popupBack"),
    menuSettings: element<HTMLButtonElement>("menuSettings"),
    priceDropAlertsToggle: element<HTMLButtonElement>("priceDropAlertsToggle"),
    monitoringToggle: element<HTMLButtonElement>("monitoringToggle"),
    clearSavedItems: element<HTMLButtonElement>("clearSavedItems"),
    clearSavedPill: element<HTMLElement>("clearSavedPill"),
    confirmClearSaved: element<HTMLButtonElement>("confirmClearSaved"),
    runtimeSendMessage,
    storageSet,
    localStorageSet,
    executeScript,
    tabsCreate,
    tabsGet,
    protectMessages: () =>
      runtimeSendMessage.mock.calls.filter(([message]) => {
        return (message as { type: string }).type === "TRACER_PROTECT_PURCHASE";
      }),
    deleteRequests: () => fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE"),
    dashboardRequests: () => fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/api/dashboard")),
    watchlistClearMessages: () => runtimeSendMessage.mock.calls.filter(([message]) => (message as {type:string}).type === 'TRACER_WATCHLIST_CLEAR'),
    scanMessages: () => tabSendMessage.mock.calls.filter(([, message]) => {
      return (message as { type: string }).type === "TRACER_SCAN_PAGE";
    }),
    productMessages: () => tabSendMessage.mock.calls.filter(([, message]) => {
      return (message as { type: string }).type === "TRACER_EXTRACT_SAVED_PRODUCT";
    }),
  };
}

async function flushPopup(): Promise<void> {
  await wait(0);
  await wait(0);
  await wait(0);
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);

  if (!node) {
    throw new Error(`Missing test element: ${id}`);
  }

  return node as T;
}

function text(id: string): string {
  return element(id).textContent?.trim() ?? "";
}
