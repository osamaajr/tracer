import { WatchlistRepository } from "../src/watchlistRepository";
import { collectionMessage } from '../src/collectionsMessages';
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gbp, type ProductPriceSnapshot, type PurchaseDraft, type SavedProduct, type SavedItem } from "@tracer/core";

const popupPath = new URL("../popup.html", import.meta.url);
const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const popupTimers = new Set<ReturnType<typeof setTimeout>>();
const fallbackPriceCheck = vi.fn<() => Promise<ProductPriceSnapshot>>(async () => { throw new Error("Store price unavailable in this fixture"); });

const purchaseDraft: PurchaseDraft = {
  retailerId: "john-lewis",
  retailerName: "Example Store",
  storeHost: "store.example.com",
  sourceUrl: "https://store.example.com/orders/123",
  orderReference: "123",
  purchasedAt: "2026-08-30T09:15:00.000Z",
  captureMethod: "generic_schema_org",
  captureConfidence: "high",
  lineItems: [
    {
      productName: "Sony WH-1000XM5",
      quantity: 1,
      pricePaid: gbp(34_999),
      productUrl: "https://store.example.com/sony-wh-1000xm5",
      productUrlConfidence: "high",
      imageUrl: "https://store.example.com/headphones.png",
    },
  ],
};

interface PopupHarnessOptions {
  collectionsPreview?: boolean;
  savedItems?: SavedItem[];
  listSavedItems?: (repository: WatchlistRepository) => Promise<SavedItem[]>;
  refreshSavedItems?: (repository: WatchlistRepository) => Promise<void>;
  savedProduct?: SavedProduct | null;
  imageCandidates?: string[];
  saveFailure?: boolean;

  cachedScanResponse?: unknown;
  protected?: boolean;
  savedProducts?: Array<SavedProduct | null>;
  protectResponse?: unknown;
  dashboardBaseUrl?: string;
  preferencesGate?: Promise<void>;
  dashboardResponse?: {
    purchases: Array<Record<string, unknown>>;
    opportunities: Array<Record<string, unknown>>;
  };
  dashboardGate?: Promise<void>;
  dashboardFailures?: number;
  priceCheckGate?: Promise<void>;
  priceCheckFails?: boolean;
  priceCheckStatus?: string;
  localValues?: Record<string, unknown>;
  pendingPurchases?: Array<Record<string, unknown>>;
  monitoringSettingsStatus?: number;
  deleteStatus?: number;
  scanResponse?: unknown;
  scanResponses?: unknown[];
  tabUrl?: string;
  capturedPageUrl?: string;
}

describe("extension popup", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-22T09:05:00.000Z"));
    fallbackPriceCheck.mockReset();
    vi.doMock("../src/storePriceCheck", () => ({
      checkStorePrice: fallbackPriceCheck,
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const timer of popupTimers) clearTimeout(timer);
    popupTimers.clear();
    vi.restoreAllMocks();
    vi.doUnmock("../src/storePriceCheck");
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
    delete (globalThis as { chrome?: unknown }).chrome;
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { window?: unknown }).window;
    globalThis.fetch = originalFetch;
  });

  it('uses Saved and Collections in the local preview without purchase scans or sync', async () => {
    const harness = await setupPopup({ collectionsPreview: true });
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('empty');
    expect(text('collectionsTab')).toBe('Collections');
    expect(text('protectedTab')).toBe('Purchased');
    expect(harness.scanMessages()).toEqual([]);
    expect(harness.runtimeSendMessage.mock.calls.some(([message]) => message.type === 'TRACER_SYNC_OPPORTUNITIES')).toBe(false);
    expect(element('clearPurchasesPill').hidden).toBe(true);
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(harness.dashboardRequests()).toEqual([]);
    element<HTMLButtonElement>('collectionsTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Start a collection');
    expect(text('itemsCount')).toBe('0 collections');
  });

  it.each(['savedTab', 'collectionsTab'])('ignores a late Purchased response after switching to %s', async tab => {
    let finish!: () => void;
    const dashboardGate = new Promise<void>(resolve => { finish = resolve; });
    await setupPopup({ dashboardGate, dashboardResponse: droppedDashboard() });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    element<HTMLButtonElement>('protectedTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Loading purchases');
    element<HTMLButtonElement>(tab).click();
    await flushPopup();
    finish();
    await flushPopup();
    expect(text('itemsList')).toContain(tab === 'savedTab' ? 'A place for your maybes' : 'Start a collection');
    expect(text('itemsList')).not.toContain('Sony');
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

  it('keeps existing Saved items and Purchased available with Collections in the public extension', async () => {
    const savedItem = {
      id: 'existing-item', name: 'Existing jeans', retailer: 'Shop', retailerId: 'shop',
      canonicalUrl: 'https://shop.example/products/jeans', savedAt: '2026-12-01T12:00:00Z', status: 'saved' as const,
    };
    const harness = await setupPopup({ savedItems: [savedItem], dashboardResponse: droppedDashboard() });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click(); await flushPopup();
    expect(text('itemsList')).toContain('Existing jeans');
    element<HTMLButtonElement>('collectionsTab').click(); await flushPopup();
    expect(text('itemsList')).toContain('Start a collection');
    element<HTMLButtonElement>('protectedTab').click(); await flushPopup();
    expect(text('itemsList')).toContain('Sony');
    element<HTMLButtonElement>('savedTab').click(); await flushPopup();
    expect(text('itemsList')).toContain('Existing jeans');
    expect(harness.localStorageSet.mock.calls.some(([value]) =>
      'tracerWatchlistV1' in value && Array.isArray(value.tracerWatchlistV1) && value.tracerWatchlistV1.length === 0,
    )).toBe(false);
  });

  it('finishes the preview scan promptly on an ordinary page', async () => {
    const harness = await setupPopup({ collectionsPreview: true, tabUrl: 'https://example.com/articles/story' });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe('empty');
    expect(harness.productMessages()).toHaveLength(1);
    expect(harness.scanMessages()).toHaveLength(0);
  });

  it('retains the product save flow in the preview and keeps legacy purchases untouched', async () => {
    const product = { name: 'Blue shoes', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example/products/shoes', savedPrice: gbp(1999) };
    const legacy = [{ id: 'old-purchase', draft: purchaseDraft }];
    const harness = await setupPopup({ collectionsPreview: true, savedProduct: product, tabUrl: product.canonicalUrl, pendingPurchases: legacy });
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
    const harness = await setupPopup({ collectionsPreview: true, localValues: { tracerCollectionsV1: { version: 1, collections: [{ id: 'shoes', name: 'Shoes', itemIds: [], createdAt: now, updatedAt: now }] } } });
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

  it('opens Saved from Your items, keeps Protected available, and restores the previous screen on Back', async () => {
    const harness = await setupPopup({
      savedItems: [{ id: 'lamp', name: 'Desk lamp', retailer: 'Shop', retailerId: 'shop', canonicalUrl: 'https://shop.example.com/products/lamp', savedAt: '2026-09-01T00:00:00Z', status: 'saved' }],
      dashboardResponse: droppedDashboard(),
    });
    await flushPopup();
    const previousScreen = harness.app.dataset.screen;
    element<HTMLButtonElement>('menuToggle').click();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('items');
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(element('protectedTab').getAttribute('aria-pressed')).toBe('false');
    expect(text('itemsList')).toContain('Desk lamp');
    expect(text('itemsList')).not.toContain('Sony');
    expect(element('popupMenu').hidden).toBe(true);
    expect(element('menuToggle').getAttribute('aria-expanded')).toBe('false');
    expect(harness.dashboardRequests()).toHaveLength(0);
    element<HTMLButtonElement>('protectedTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Sony');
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
    const harness = await setupPopup({ dashboardResponse: droppedDashboard() });
    await flushPopup();
    element<HTMLButtonElement>('yourItemsMenu').click();
    await flushPopup();
    expect(element('savedTab').getAttribute('aria-pressed')).toBe('true');
    expect(text('itemsList')).toContain('A place for your maybes.');
    expect(harness.dashboardRequests()).toHaveLength(0);
    expect(harness.tabsCreate).not.toHaveBeenCalled();
  });

  it("saves a product, shows confirmation, deduplicates, and separates Saved from Protected", async () => {
    const harness = await setupPopup({
      savedProduct: {name:'Desk lamp',retailer:'shop.example.com',retailerId:'store_shop-example-com',canonicalUrl:'https://shop.example.com/products/lamp'},
      scanResponse: {ok:false,failureReason:'not_purchase_page'},
      tabUrl:'https://shop.example.com/products/lamp',
      dashboardResponse: droppedDashboard(),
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
    element<HTMLButtonElement>('protectedTab').click();
    await flushPopup();
    expect(text('itemsList')).toContain('Sony');
    expect(text('itemsList')).not.toContain('Desk lamp');
    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe('watchlist');
    element<HTMLButtonElement>('scan').click();
    await flushPopup();
    expect(text('watchHeading')).toBe('Already saved.');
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
      scanResponse: {ok:false,failureReason:'not_purchase_page'},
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
    element<HTMLButtonElement>('protectedTab').click();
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
      scanResponse:{ok:false,failureReason:'not_purchase_page'},
    });
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('empty');
    expect(text('watchProduct')).not.toContain('Lamp');
  });

  it('does not save a stale product after the page navigates', async () => {
    const harness = await setupPopup({
      savedProduct:{name:'Lamp',retailer:'Shop',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},
      tabUrl:'https://shop.example.com/products/lamp',
      scanResponse:{ok:false,failureReason:'not_purchase_page'},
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
      scanResponse: {ok:false,failureReason:'not_purchase_page'},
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
    const harness = await setupPopup({savedProduct:{name:'Lamp',retailer:'shop.example.com',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},saveFailure:true,scanResponse:{ok:false,failureReason:'not_purchase_page'},tabUrl:'https://shop.example.com/products/lamp'});
    await flushPopup();
    element<HTMLButtonElement>('saveToTracer').click();
    await flushPopup();
    expect(element<HTMLButtonElement>('saveToTracer').disabled).toBe(false);
    expect(text('watchFeedback')).toContain('Could not save');
    expect(harness.protectMessages()).toHaveLength(0);
  });

  it("never offers saving a detected purchase or runs deeper product extraction for it", async () => {
    const harness=await setupPopup();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe('detected');
    expect(harness.productMessages()).toHaveLength(0);
  });

  it("enters a loading state and prevents duplicate protect clicks", async () => {
    const protectCallbacks: Array<(response: unknown) => void> = [];
    const harness = await setupPopup({
      protectResponse: "defer",
      onProtectCallback: (callback) => protectCallbacks.push(callback),
    });
    await flushPopup();

    harness.protectButton.click();
    harness.protectButton.click();

    expect(harness.protectButton.disabled).toBe(true);
    expect(harness.protectButton.textContent).toBe("Protecting...");
    expect(harness.protectMessages()).toHaveLength(1);

    protectCallbacks[0]?.({
      ok: true,
      response: {
        accepted: [{ status: "created", purchase: { id: "pur_123" } }],
        rejected: [],
      },
    });
    await flushPopup();
  });

  it("shows nothing to save on ordinary pages", async () => {
    const harness = await setupPopup({
      dashboardBaseUrl: "https://app.tracer.test",
      scanResponse: {
        ok: false,
        failureReason: "not_purchase_page",
        error: "No order confirmation data found on this page.",
      },
      tabUrl: "https://example.com/articles/story",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("empty");
    expect(text("stateTitle")).toBe("Nothing to save here");
    expect(text("idleHeading")).toBe("Nothing to save here");
    element<HTMLButtonElement>("emptyContinueBrowsing").click();
    expect(window.close).toHaveBeenCalled();

    harness.protectedItemsCta.click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe("items");
    expect(harness.tabsCreate).not.toHaveBeenCalled();

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("empty");

    harness.howItWorksButton.click();
    expect(harness.tabsCreate).toHaveBeenCalledWith({
      url: "https://app.tracer.test/#demo",
    });
  });

  it("does not scan or show a purchase on an Argos delivery step", async () => {
    const harness = await setupPopup({
      scanResponse: { ok: true, draft: purchaseDraft },
      tabUrl: "https://www.argos.co.uk/checkout/e8cd0ac7-67f9-4334-8157-304eac0011c6/delivery",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("empty");
    expect(text("stateCopy")).toBe("Open Tracer after your order is complete.");
    expect(harness.scanMessages()).toHaveLength(0);
    expect(harness.executeScript).not.toHaveBeenCalled();
  });

  it("scans the page when an automatic purchase cache is unavailable", async () => {
    const harness = await setupPopup({
      cachedScanResponse: null,
      scanResponse: {
        ok: true,
        draft: purchaseDraft,
        summary: {
          retailerName: purchaseDraft.retailerName,
          productName: purchaseDraft.lineItems[0]?.productName,
          itemCount: 1,
          totalDisplay: "£349.99",
          confidence: "high",
        },
      },
      tabUrl: "https://shopify.com/83196445016/account/orders/example",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("detected");
    expect(harness.executeScript).toHaveBeenCalledWith({
      target: { tabId: 1 },
      files: ["genericCapture.js", "watchlistCapture.js"],
    });
    expect(harness.scanMessages()).toHaveLength(1);
  });

  it("retries detection when the order details arrive just after the popup opens", async () => {
    const harness = await setupPopup({
      cachedScanResponse: null,
      scanResponses: [
        { ok: false, failureReason: "incomplete" },
        {
          ok: true,
          draft: purchaseDraft,
          summary: {
            retailerName: purchaseDraft.retailerName,
            productName: purchaseDraft.lineItems[0]?.productName,
            itemCount: 1,
            totalDisplay: "£349.99",
            confidence: "high",
          },
        },
      ],
      tabUrl: "https://shopify.com/83196445016/account/orders/example",
    });

    await wait(400);
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("detected");
    expect(harness.scanMessages()).toHaveLength(2);
  });

  it("retries product extraction when the storefront is still rendering", async () => {
    const product: SavedProduct = {
      name: "Desk lamp",
      retailer: "Shop",
      retailerId: "store_shop-example-com",
      canonicalUrl: "https://shop.example.com/products/lamp",
    };
    const harness = await setupPopup({
      scanResponse: { ok: false, failureReason: "not_purchase_page" },
      savedProducts: [null, product],
      tabUrl: "https://shop.example.com/products/lamp",
    });

    await wait(400);
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("watchlist");
    expect(text("watchProduct")).toContain("Desk lamp");
    expect(harness.productMessages()).toHaveLength(2);
  });

  it("keeps manual opens save-focused when the page is not a purchase", async () => {
    const harness = await setupPopup({
      scanResponse: {
        ok: false,
        error: "Tracer could not read enough purchase details yet.",
      },
      tabUrl: "https://shop.example.com/checkout/order-confirmation/ABC",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("detecting");
    await wait(1_200);
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("empty");
    expect(text("stateTitle")).toBe("Nothing to save here");
    expect(text("stateCopy")).toBe("Open Tracer on a product page to save it for later.");
  });

  it("offers the watchlist when manually opened on a product page", async () => {
    const harness = await setupPopup({
      scanResponse: {
        ok: false,
        failureReason: "incomplete",
        error: "Tracer could not read enough purchase details yet.",
      },
      savedProduct: {
        name: "Oversized flannel shirt",
        retailer: "H&M",
        retailerId: "store_www2-hm-com",
        canonicalUrl: "https://www2.hm.com/en_gb/productpage.1360951001.html",
        savedPrice: gbp(3_799),
      },
      tabUrl: "https://www2.hm.com/en_gb/productpage.1360951001.html",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("watchlist");
    expect(text("watchProduct")).toContain("Oversized flannel shirt");
    expect(text("saveToTracer")).toBe("Save to Tracer");
  });

  it("shows no purchase found when the scanner identifies an image-gallery page", async () => {
    const harness = await setupPopup({
      scanResponse: {
        ok: false,
        failureReason: "not_purchase_page",
        error: "No order confirmation data found on this page.",
      },
      tabUrl: "https://dribbble.com/shots/26732309-skincare-order-confirmation-ui",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("empty");
    expect(text("idleHeading")).toBe("Nothing to save here");
    expect(text("stateCopy")).not.toContain("RangeError");
  });

  it("renders the protected state with the protected purchase summary", async () => {
    const harness = await setupPopup({
      protectResponse: {
        ok: true,
        response: {
          accepted: [{ status: "created", purchase: { id: "pur_123" } }],
          rejected: [],
        },
      },
      dashboardBaseUrl: "https://app.tracer.test",
    });
    await flushPopup();

    harness.protectButton.click();
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("protected");
    expect(harness.app.dataset.celebrate).toBe("true");
    expect(text("successTitle")).toBe("Purchase protected");
    expect(text("summaryProductName")).toBe("Sony WH-1000XM5");
    expect(text("summaryPaid")).toBe("£349.99");
    expect(text("summaryStatus")).toBe("Monitoring active");

    harness.dashboardCta.click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe("items");

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("protected");
  });

  it("shows already protected purchases without replaying confetti", async () => {
    const harness = await setupPopup({
      protected: true,
      dashboardBaseUrl: "https://app.tracer.test",
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("duplicate");
    expect(harness.app.dataset.celebrate).toBe("false");
    expect(text("successTitle")).toBe("Already protected");
    expect(text("summaryProductName")).toBe("Sony WH-1000XM5");
    expect(text("summaryPaid")).toBe("£349.99");

    harness.dashboardCta.click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe("items");

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("duplicate");
  });

  it("preserves the final charge independently of the item price and focuses without scrolling", async () => {
    const receiptDraft: PurchaseDraft = {
      ...purchaseDraft,
      orderTotalPaid: gbp(2199),
      lineItems: [{ ...purchaseDraft.lineItems[0]!, productName: "Graphic Beanie", pricePaid: gbp(1800) }],
    };
    const harness = await setupPopup({
      cachedScanResponse: { ok: true, draft: receiptDraft },
      protectResponse: {
        ok: true,
        response: { accepted: [{ status: "created", purchase: { id: "pur_beanie" } }], rejected: [] },
      },
    });
    await flushPopup();
    expect(text("totalPaid")).toBe("£21.99");
    expect(text("detectedPaidLabel")).toBe("Order total paid");
    const focus = vi.spyOn(harness.dashboardCta, "focus");
    harness.protectButton.click();
    await flushPopup();
    expect(text("summaryPaid")).toBe("£21.99");
    expect(text("summaryPaidLabel")).toBe("Order total paid");
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    const sent = harness.runtimeSendMessage.mock.calls.find(([message]) => message.type === "TRACER_PROTECT_PURCHASE");
    expect(sent?.[0]).toMatchObject({ purchaseDraft: { orderTotalPaid: gbp(2199), lineItems: [{ pricePaid: gbp(1800) }] } });
  });

  it("returns from details to the list and from the list to the original screen", async () => {
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: droppedDashboard(),
    });
    await flushPopup();

    harness.dashboardCta.click();
    await flushPopup();
    const protectedImage = harness.firstItem().querySelector("img");
    expect(protectedImage?.getAttribute("src")).toBe("https://store.example.com/headphones.png");
    expect(protectedImage?.getAttribute("loading")).toBe("lazy");
    harness.firstItem().click();
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("detail");
    expect(text("detailStatus")).toBe("● Price dropped by £30");
    expect(element("detailStatus").dataset.alert).toBe("true");
    expect(text("detailPaid")).toBe("£349");
    expect(text("detailCurrentPrice")).toBe("£319");
    expect(element<HTMLImageElement>("detailImage").getAttribute("src")).toBe("https://store.example.com/headphones.png");
    expect(text("detailMonitoringInsight")).toContain("Last checked");
    expect(element<HTMLAnchorElement>("detailProductAction").href).toBe("https://store.example.com/sony-wh-1000xm5");
    expect(element<HTMLAnchorElement>("detailProductAction").target).toBe("_blank");
    expect(element<HTMLAnchorElement>("detailProductAction").hidden).toBe(false);
    element<HTMLButtonElement>("detailAlertsSwitch").click();
    expect(element<HTMLButtonElement>("detailAlertsSwitch").getAttribute("aria-checked")).toBe("false");

    harness.popupBack.click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe("items");
    expect(harness.dashboardRequests()).toHaveLength(1);

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("duplicate");
  });

  it("shows the smaller shimmer only while a real price check is running", async () => {
    let releaseCheck!: () => void;
    const priceCheckGate = new Promise<void>((resolve) => { releaseCheck = resolve; });
    const dashboard = droppedDashboard();
    dashboard.purchases[0]!.currentPriceDisplay = null as unknown as string;
    dashboard.purchases[0]!.monitoringStatus = "watching";
    const harness = await setupPopup({ protected: true, dashboardResponse: dashboard, priceCheckGate });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    await flushPopup();
    expect(harness.priceCheckRequests()).toHaveLength(1);
    expect(text("detailCurrentPrice")).toBe("Checking");
    expect(element("detailCurrentPrice").dataset.checking).toBe("true");
    releaseCheck();
    await flushPopup();
    expect(text("detailCurrentPrice")).toBe("£319.99");
    expect(element("detailCurrentPrice").dataset.checking).toBe("false");
  });

  it("stops the checking shimmer and reports an unavailable price after failure", async () => {
    const dashboard = droppedDashboard();
    dashboard.purchases[0]!.currentPriceDisplay = null as unknown as string;
    dashboard.purchases[0]!.monitoringStatus = "watching";
    const harness = await setupPopup({ protected: true, dashboardResponse: dashboard, priceCheckFails: true });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    await flushPopup();
    expect(harness.priceCheckRequests()).toHaveLength(1);
    await vi.waitFor(() => expect(text("detailCurrentPrice")).toBe("Unable to check"));
    expect(element("detailCurrentPrice").dataset.checking).toBe("false");
  });

  it("uses the browser fallback when an HTTP-successful server check still reports failure", async () => {
    fallbackPriceCheck.mockResolvedValueOnce({
      retailerId: purchaseDraft.retailerId, productName: purchaseDraft.lineItems[0]!.productName,
      productUrl: purchaseDraft.lineItems[0]!.productUrl!, price: gbp(31_900),
      observedAt: "2026-09-22T09:05:00.000Z", availability: "in_stock",
    });
    const dashboard = droppedDashboard();
    dashboard.purchases[0]!.monitoringStatus = "unable_to_check";
    const harness = await setupPopup({ protected: true, dashboardResponse: dashboard, priceCheckStatus: "unable_to_check" });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    await vi.waitFor(() => expect(text("detailCurrentPrice")).toBe("£319"));
    expect(fallbackPriceCheck).toHaveBeenCalledOnce();
    expect(text("detailStatus")).toBe("● Price dropped by £30");
    expect(element("detailStatus").dataset.error).toBe("false");
    const cacheWrite = harness.localStorageSet.mock.calls.find(([values]) =>
      Object.keys(values).some((key) => key.startsWith("tracerPurchasePriceCheck:")))?.[0];
    expect(cacheWrite).toBeDefined();
    // A fresh popup must retain the verified price instead of reverting to the
    // server's older failure when rendering Purchased.
    vi.resetModules();
    const reopened = await setupPopup({ protected: true, dashboardResponse: dashboard, localValues: cacheWrite! });
    await flushPopup();
    reopened.dashboardCta.click();
    await flushPopup();
    expect(reopened.firstItem().textContent).toContain("Price dropped");
    expect(reopened.firstItem().dataset.error).toBe("false");
    dashboard.purchases[0]!.recentActivity.push({
      type: "monitoring_error", title: "Unable to check", description: "Store blocked request",
      occurredAt: "2026-09-22T09:05:00.000Z",
    });
    vi.resetModules();
    const newerFailure = await setupPopup({ protected: true, dashboardResponse: dashboard, localValues: cacheWrite! });
    await flushPopup();
    newerFailure.dashboardCta.click();
    await flushPopup();
    expect(newerFailure.firstItem().dataset.error).toBe("true");
    expect(newerFailure.firstItem().textContent).toContain("Unable to check");
  });

  it("keeps the last verified price visible when a refresh fails", async () => {
    const dashboard = droppedDashboard();
    dashboard.purchases[0]!.lastCheckedAt = "2026-09-01T08:00:00.000Z";
    const harness = await setupPopup({ protected: true, dashboardResponse: dashboard, priceCheckFails: true });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    await flushPopup();

    expect(harness.priceCheckRequests()).toHaveLength(1);
    await vi.waitFor(() => expect(element("detailCurrentPrice").dataset.checking).toBe("false"));
    expect(text("detailCurrentPrice")).toBe("£319");
    expect(text("detailPriceNote")).toContain("latest check failed");
    expect(element("detailCurrentPrice").dataset.checking).toBe("false");
    expect(element("detailCurrentPrice").parentElement?.querySelector(".detail-price-label")?.textContent).toBe("Last checked price");
    expect(text("detailStatus")).toBe("● Unable to check");
    expect(element("detailStatus").dataset.error).toBe("true");
    expect(element("detailStatus").dataset.alert).toBe("false");
    expect(element("detailPriceCard").dataset.alert).toBe("false");
    harness.popupBack.click();
    await flushPopup();
    expect(harness.firstItem().dataset.error).toBe("true");
    expect(harness.firstItem().textContent).toContain("Unable to check");
  });

  it("shows a red out-of-stock status separately from a verified price", async () => {
    const dashboard = droppedDashboard();
    const purchase = dashboard.purchases[0]! as Record<string, unknown>;
    purchase.monitoringStatus = "unavailable";
    purchase.checkedOnStore = true;
    const harness = await setupPopup({ protected: true, dashboardResponse: dashboard });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    expect(harness.firstItem().dataset.error).toBe("true");
    expect(harness.firstItem().textContent).toContain("Out of stock");
    harness.firstItem().click();
    await flushPopup();
    expect(text("detailCurrentPrice")).toBe("£319");
    expect(text("detailStatus")).toBe("● Out of stock");
    expect(element("detailStatus").dataset.error).toBe("true");
    expect(text("detailPriceNote")).toContain("Price listed by the store");
    expect(text("detailPriceNote")).toContain("out of stock");
    expect(text("detailMonitoringState")).toBe("Out of stock");
    expect(harness.priceCheckRequests()).toHaveLength(0);
  });

  it("keeps failures red even with a recent locally verified price and retries on reopen", async () => {
    const dashboard = droppedDashboard();
    const purchase = dashboard.purchases[0]! as Record<string, unknown>;
    purchase.monitoringStatus = "unable_to_check";
    purchase.checkedOnStore = true;
    const harness = await setupPopup({ protected: true, dashboardResponse: dashboard, priceCheckFails: true });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    await vi.waitFor(() => expect(element("detailCurrentPrice").dataset.checking).toBe("false"));
    expect(harness.priceCheckRequests()).toHaveLength(1);
    expect(text("detailCurrentPrice")).toBe("£319");
    expect(element("detailCurrentPrice").parentElement?.querySelector(".detail-price-label")?.textContent).toBe("Last checked price");
    expect(text("detailStatus")).toBe("● Unable to check");
    expect(element("detailStatus").dataset.error).toBe("true");
    expect(text("detailMonitoringInsight")).toContain("Tracer will retry");
  });

  it("preserves out-of-stock availability in local checks and pending purchase storage", async () => {
    fallbackPriceCheck.mockResolvedValueOnce({
      retailerId: purchaseDraft.retailerId,
      productName: purchaseDraft.lineItems[0]!.productName,
      productUrl: purchaseDraft.lineItems[0]!.productUrl!,
      price: gbp(31_900),
      observedAt: "2026-09-22T09:05:00.000Z",
      availability: "out_of_stock",
    });
    const harness = await setupPopup({
      protected: true,
      pendingPurchases: [{ id: "local_pending", draft: purchaseDraft, queuedAt: "2026-09-22T09:00:00.000Z" }],
    });
    await flushPopup();
    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    await vi.waitFor(() => expect(text("detailStatus")).toBe("● Out of stock"));
    expect(text("detailCurrentPrice")).toBe("£319");
    expect(element("detailStatus").dataset.error).toBe("true");
    await vi.waitFor(() => expect(harness.localStorageSet).toHaveBeenCalledWith({
      tracerPendingPurchases: [expect.objectContaining({ priceChecks: {
        0: expect.objectContaining({ price: gbp(31_900), availability: "out_of_stock" }),
      } })],
    }));
    harness.popupBack.click();
    await flushPopup();
    expect(harness.firstItem().textContent).toContain("Out of stock");
    expect(harness.firstItem().dataset.error).toBe("true");
  });

  it("reuses the automatic background scan when the popup opens", async () => {
    const harness = await setupPopup({
      cachedScanResponse: {
        ok: true,
        draft: purchaseDraft,
        summary: {
          retailerName: purchaseDraft.retailerName,
          productName: purchaseDraft.lineItems[0]?.productName,
          itemCount: 1,
          totalDisplay: "£349.99",
          confidence: "high",
        },
      },
    });
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("detected");
    expect(harness.executeScript).not.toHaveBeenCalled();
    expect(harness.scanMessages()).toHaveLength(0);
    expect(harness.dashboardRequests()).toHaveLength(0);
  });

  it("opens settings, persists both switches, and returns to the previous view", async () => {
    const harness = await setupPopup({ protected: true });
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
    expect(harness.app.dataset.screen).toBe("duplicate");
  });

  it("keeps monitoring off and greys every protected item when server sync fails", async () => {
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: droppedDashboard(),
      monitoringSettingsStatus: 503,
    });
    await flushPopup();

    harness.dashboardCta.click();
    await flushPopup();
    harness.menuSettings.click();
    harness.monitoringToggle.click();
    await flushPopup();

    expect(harness.monitoringToggle.getAttribute("aria-checked")).toBe("false");
    expect(harness.storageSet).toHaveBeenCalledWith({ monitoringEnabled: false });

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("items");
    expect(harness.firstItem().dataset.paused).toBe("true");
    expect(harness.firstItem().textContent).toContain("Paused");
    expect(harness.firstItem().textContent).not.toContain("Price dropped");
  });

  it("marks an unable-to-check purchase as an error", async () => {
    const dashboard = droppedDashboard();
    dashboard.purchases[0]!.monitoringStatus = "unable_to_check";
    dashboard.purchases[0]!.currentPriceDisplay = "Unable to check";
    dashboard.opportunities = [];
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: dashboard,
    });
    await flushPopup();

    harness.dashboardCta.click();
    await flushPopup();

    expect(harness.firstItem().dataset.error).toBe("true");
    expect(harness.firstItem().textContent).toContain("Unable to check");
  });

  it("clears every protected purchase from settings", async () => {
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: droppedDashboard(),
    });
    await flushPopup();

    harness.menuSettings.click();
    harness.clearProtectedPurchases.click();
    expect(harness.deleteRequests()).toHaveLength(0);
    harness.confirmClearPurchases.click();
    await flushPopup();

    expect(harness.deleteRequests()).toHaveLength(1);
    expect(text("menuItemsCount")).toBe("(0)");
    expect(harness.clearProtectedPurchases.disabled).toBe(false);
  });

  it("clears offline protected purchases locally without sending synthetic ids to the API", async () => {
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: { purchases: [], opportunities: [] },
      pendingPurchases: [{ id: "pending_123", draft: purchaseDraft, queuedAt: "2026-09-11T10:00:00.000Z" }],
    });
    await flushPopup();

    harness.dashboardCta.click();
    await flushPopup();
    expect(text("itemsList")).toContain("Sony WH-1000XM5");
    harness.menuSettings.click();
    harness.clearProtectedPurchases.click();
    harness.confirmClearPurchases.click();
    await flushPopup();

    expect(harness.deleteRequests()).toHaveLength(0);
    expect(harness.localStorageSet).toHaveBeenCalledWith({ tracerPendingPurchases: [] });
    expect(text("itemsCount")).toBe("0 items");
  });

  it("lists every item from one protected multi-item order separately", async () => {
    const multiItemDraft: PurchaseDraft = {
      ...purchaseDraft,
      orderReference: "MULTI-123",
      lineItems: [
        { productName: "Canvas jacket", quantity: 1, pricePaid: gbp(6_400), productUrl: "https://store.example.com/canvas-jacket" },
        { productName: "Heavyweight tee", quantity: 2, pricePaid: gbp(2_500), productUrl: "https://store.example.com/heavyweight-tee" },
        { productName: "Cotton cap", quantity: 1, pricePaid: gbp(1_850), productUrl: "https://store.example.com/cotton-cap" },
      ],
    };
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: { purchases: [], opportunities: [] },
      pendingPurchases: [{ id: "pending_multi", draft: multiItemDraft, queuedAt: "2026-09-16T10:00:00.000Z" }],
    });
    await flushPopup();

    harness.dashboardCta.click();
    await flushPopup();

    expect(text("itemsCount")).toBe("3 items");
    expect(text("itemsList")).toContain("Canvas jacket");
    expect(text("itemsList")).toContain("Heavyweight tee");
    expect(text("itemsList")).toContain("Cotton cap");
  });

  it("clears local purchases even when the server is unreachable", async () => {
    const harness = await setupPopup({
      protected: true,
      pendingPurchases: [{ id: "pending_offline", draft: purchaseDraft, queuedAt: "2026-09-11T10:00:00.000Z" }],
    });
    await flushPopup();
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    harness.menuSettings.click();
    harness.clearProtectedPurchases.click();
    harness.confirmClearPurchases.click();
    await flushPopup();
    expect(harness.localStorageSet).toHaveBeenCalledWith({ tracerPendingPurchases: [] });
    expect(document.body.textContent).toContain("Local purchases cleared. Reconnect to clear server purchases.");
    expect(harness.confirmClearPurchases.disabled).toBe(false);
  });

  it("retries a failed purchase load when refresh is clicked", async () => {
    const harness = await setupPopup({
      dashboardResponse: droppedDashboard(),
      dashboardFailures: 1,
    });
    await flushPopup();

    harness.protectedItemsCta.click();
    await flushPopup();
    expect(text("itemsList")).toContain("No purchases saved offline");

    element<HTMLButtonElement>("itemsList").querySelector<HTMLButtonElement>(".items-refresh")!.click();
    await flushPopup();
    expect(harness.dashboardRequests()).toHaveLength(2);
    expect(text("itemsList")).toContain("Sony WH-1000XM5");
  });

  it("confirms before clearing saved items and leaves protected purchases alone", async () => {
    const harness = await setupPopup({
      savedProduct: {name:'Desk lamp',retailer:'shop.example.com',retailerId:'shop',canonicalUrl:'https://shop.example.com/products/lamp'},
      scanResponse: {ok:false,failureReason:'not_purchase_page'},
      tabUrl:'https://shop.example.com/products/lamp',
      dashboardResponse: droppedDashboard(),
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

  it("deletes the final item, shows the empty list, and returns to a protectable purchase", async () => {
    const harness = await setupPopup({
      protected: true,
      dashboardResponse: droppedDashboard(),
    });
    await flushPopup();

    harness.dashboardCta.click();
    await flushPopup();
    harness.firstItem().click();
    harness.deleteItem.click();
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("items");
    expect(text("itemsCount")).toBe("0 items");
    expect(text("itemsList")).toContain("No protected purchases");
    expect(harness.deleteRequests()).toHaveLength(1);

    harness.popupBack.click();
    expect(harness.app.dataset.screen).toBe("detected");
  });

  it("keeps item details usable when deletion fails", async () => {
    const harness = await setupPopup({
      dashboardResponse: droppedDashboard(),
      deleteStatus: 500,
    });
    await flushPopup();

    harness.protectedItemsCta.click();
    await flushPopup();
    harness.firstItem().click();
    harness.deleteItem.click();
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("detail");
    expect(text("detailStatus")).toBe("Couldn’t remove this item. Try again.");
    expect(harness.deleteItem.disabled).toBe(false);
  });

  it.each([false, true])("keeps a deletion error visible after a delayed price check (failure: %s)", async (priceCheckFails) => {
    let releaseCheck!: () => void;
    const priceCheckGate = new Promise<void>((resolve) => { releaseCheck = resolve; });
    const dashboard = droppedDashboard();
    dashboard.purchases[0]!.lastCheckedAt = "2026-09-01T08:00:00.000Z";
    const harness = await setupPopup({ dashboardResponse: dashboard, deleteStatus: 500, priceCheckGate, priceCheckFails });
    await flushPopup();
    harness.protectedItemsCta.click();
    await flushPopup();
    harness.firstItem().click();
    await flushPopup();
    expect(text("detailCurrentPrice")).toBe("Checking");
    harness.deleteItem.click();
    await flushPopup();
    expect(text("detailStatus")).toBe("Couldn’t remove this item. Try again.");
    releaseCheck();
    await vi.waitFor(() => priceCheckFails
      ? expect(fallbackPriceCheck).toHaveBeenCalledTimes(1)
      : expect(harness.dashboardRequests()).toHaveLength(2));
    await flushPopup();
    expect(text("detailStatus")).toBe("Couldn’t remove this item. Try again.");
    expect(element("detailCurrentPrice").dataset.checking).toBe("false");
    expect(harness.deleteItem.disabled).toBe(false);
  });

  it("saves the purchase locally when the service is unavailable", async () => {
    const protectResponse: unknown = {
      ok: false,
      error: "Tracer API returned 500",
    };
    const harness = await setupPopup({
      protectResponse: () => protectResponse,
    });
    await flushPopup();

    harness.protectButton.click();
    await flushPopup();

    expect(harness.app.dataset.screen).toBe("protected");
    expect(text("successTitle")).toBe("Purchase saved");
    expect(text("successCopy")).toContain("Saved on this device");
    expect(text("summaryStatus")).toBe("Watching");
    expect(harness.localStorageSet).toHaveBeenCalledWith(expect.objectContaining({
      tracerPendingPurchases: expect.any(Array),
    }));

    harness.dashboardCta.click();
    await flushPopup();
    expect(harness.app.dataset.screen).toBe("items");
    expect(text("itemsList")).toContain("Sony WH-1000XM5");
    expect(text("itemsList")).toContain("Watching");
  });
});

async function setupPopup(
  options: PopupHarnessOptions & {
    protectResponse?: unknown | (() => unknown);
    onProtectCallback?: (callback: (response: unknown) => void) => void;
  } = {},
) {
  if (options.collectionsPreview) vi.stubEnv('VITE_TRACER_COLLECTIONS_PREVIEW', 'true');
  const { window } = parseHTML(readFileSync(popupPath, "utf8"));
  vi.spyOn(window, "setTimeout").mockImplementation((...args: Parameters<typeof setTimeout>) => {
    const timer = originalSetTimeout(...args);
    popupTimers.add(timer);
    return timer;
  });
  const defaultPurchaseScan = {
    ok: true,
    draft: purchaseDraft,
    summary: {
      retailerName: purchaseDraft.retailerName,
      productName: purchaseDraft.lineItems[0]?.productName,
      itemCount: 1,
      totalDisplay: "£349.99",
      confidence: "high",
    },
  };
  const cachedScanResponse = options.cachedScanResponse ?? (
    options.scanResponse === undefined && options.scanResponses === undefined && options.savedProduct === undefined
      ? defaultPurchaseScan
      : null
  );
  const runtimeSendMessage = vi.fn((message: { type: string }, callback: (response: unknown) => void) => {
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
    if (message.type === "TRACER_GET_CACHED_PAGE_SCAN") {
      callback(cachedScanResponse
        ? { ok: true, response: cachedScanResponse }
        : { ok: false });
      return;
    }

    if (message.type === "TRACER_SYNC_OPPORTUNITIES") {
      callback({
        ok: true,
        response: {
          protectedPurchaseCount: 0,
          openOpportunityCount: 0,
        },
      });
      return;
    }

    if (message.type === "TRACER_CHECK_PURCHASE_PROTECTION") {
      callback({
        ok: true,
        response: {
          protected: Boolean(options.protected),
          purchase: options.protected
            ? {
                id: "pur_existing",
                productName: purchaseDraft.lineItems[0]?.productName,
                pricePaid: purchaseDraft.lineItems[0]?.pricePaid,
                pricePaidDisplay: "£349.99",
              }
            : null,
        },
      });
      return;
    }

    if (message.type === "TRACER_PROTECT_PURCHASE") {
      if (options.protectResponse === "defer") {
        options.onProtectCallback?.(callback);
        return;
      }

      callback(
        typeof options.protectResponse === "function"
          ? options.protectResponse()
          : options.protectResponse,
      );
    }
  });
  const tabsCreate = vi.fn();
  const tabsGet = vi.fn(async () => ({ id: 1, url: options.tabUrl ?? purchaseDraft.sourceUrl }));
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
  let scanResponseIndex = 0;
  let savedProductIndex = 0;
  const tabSendMessage = vi.fn((_tabId: number, _message: unknown, callback: (response: unknown) => void) => {
    if ((_message as {type:string}).type === 'TRACER_EXTRACT_SAVED_PRODUCT') {
      return Promise.resolve({
        pageUrl: options.capturedPageUrl ?? options.tabUrl ?? purchaseDraft.sourceUrl,
        product: options.savedProducts
          ? options.savedProducts[Math.min(savedProductIndex++, options.savedProducts.length - 1)] ?? null
          : options.savedProduct ?? null,
        imageCandidates: options.imageCandidates ?? [],
      });
    }
    const sequenceResponse = options.scanResponses
      ? options.scanResponses[Math.min(scanResponseIndex++, options.scanResponses.length - 1)]
      : undefined;
    callback(sequenceResponse ?? options.scanResponse ?? defaultPurchaseScan);
  });
  const dashboard = structuredClone(options.dashboardResponse ?? {
    purchases: [],
    opportunities: [],
  });
  let remainingDashboardFailures = options.dashboardFailures ?? 0;
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/check-price") && init?.method === "POST") {
      await options.priceCheckGate;
      if (options.priceCheckFails) return { ok: false, status: 502 };
      dashboard.purchases[0]!.currentPriceDisplay = "£319.99";
      if (options.priceCheckStatus) dashboard.purchases[0]!.monitoringStatus = options.priceCheckStatus;
      return { ok: true, status: 200 };
    }
    if (url.endsWith("/api/dashboard")) {
      await options.dashboardGate;
      if (remainingDashboardFailures > 0) {
        remainingDashboardFailures -= 1;
        throw new TypeError("Failed to fetch");
      }
      return {
        ok: true,
        status: 200,
        json: async () => structuredClone(dashboard),
      };
    }

    if (url.endsWith("/api/settings/monitoring") && init?.method === "PUT") {
      const status = options.monitoringSettingsStatus ?? 204;
      return { ok: status >= 200 && status < 300, status };
    }

    if (init?.method === "DELETE") {
      const status = options.deleteStatus ?? 204;
      if (status === 204) {
        const purchaseId = decodeURIComponent(url.split("/").at(-1) ?? "");
        dashboard.purchases = dashboard.purchases.filter((purchase) => purchase.id !== purchaseId);
        dashboard.opportunities = dashboard.opportunities.filter(
          (opportunity) => opportunity.purchaseId !== purchaseId,
        );
      }
      return { ok: status >= 200 && status < 300, status };
    }

    throw new Error(`Unexpected fetch: ${url}`);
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
        getURL: vi.fn(() => new URL("../src/storePriceCheck.ts", import.meta.url).href),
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
        query: vi.fn().mockResolvedValue([{ id: 1, url: options.tabUrl ?? purchaseDraft.sourceUrl }]),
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
    protectButton: element<HTMLButtonElement>("protect"),
    dashboardCta: element<HTMLButtonElement>("dashboardCta"),
    protectedItemsCta: element<HTMLButtonElement>("protectedItemsCta"),
    popupBack: element<HTMLButtonElement>("popupBack"),
    menuSettings: element<HTMLButtonElement>("menuSettings"),
    priceDropAlertsToggle: element<HTMLButtonElement>("priceDropAlertsToggle"),
    monitoringToggle: element<HTMLButtonElement>("monitoringToggle"),
    clearProtectedPurchases: element<HTMLButtonElement>("clearProtectedPurchases"),
    confirmClearPurchases: element<HTMLButtonElement>("confirmClearPurchases"),
    clearSavedItems: element<HTMLButtonElement>("clearSavedItems"),
    clearSavedPill: element<HTMLElement>("clearSavedPill"),
    confirmClearSaved: element<HTMLButtonElement>("confirmClearSaved"),
    deleteItem: element<HTMLButtonElement>("deleteItem"),
    howItWorksButton: element<HTMLButtonElement>("howItWorks"),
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
    priceCheckRequests: () => fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/check-price")),
    watchlistClearMessages: () => runtimeSendMessage.mock.calls.filter(([message]) => (message as {type:string}).type === 'TRACER_WATCHLIST_CLEAR'),
    scanMessages: () => tabSendMessage.mock.calls.filter(([, message]) => {
      return (message as { type: string }).type === "TRACER_SCAN_PAGE";
    }),
    productMessages: () => tabSendMessage.mock.calls.filter(([, message]) => {
      return (message as { type: string }).type === "TRACER_EXTRACT_SAVED_PRODUCT";
    }),
    firstItem: () => element<HTMLElement>("itemsList").querySelector<HTMLButtonElement>(".item-row")!,
  };
}

function droppedDashboard() {
  return {
    purchases: [{
      id: "pur_existing",
      productName: "Sony WH-1000XM5",
      retailerName: "Example Store",
      storeHost: "store.example.com",
      productUrl: "https://store.example.com/sony-wh-1000xm5",
      purchasedAt: "2026-08-30T09:15:00.000Z",
      createdAt: "2026-08-30T09:15:00.000Z",
      imageUrl: "https://store.example.com/headphones.png",
      pricePaid: gbp(34_900),
      currentPriceDisplay: "£319",
      lastCheckedAt: "2026-09-22T09:00:00.000Z",
      monitoringStatus: "price_dropped",
      savingDisplay: "£30",
      recentActivity: [{
        type: "price_dropped",
        title: "Price dropped",
        description: "Price is down £30.",
        occurredAt: "2026-09-22T09:00:00.000Z",
      }],
    }],
    opportunities: [{
      purchaseId: "pur_existing",
      potentialSavingDisplay: "£30",
      status: "open",
    }],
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
