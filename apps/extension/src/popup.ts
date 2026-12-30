import {mountGrowth} from './growthPopup';
import { normalizeSavedUrl, productImageIdentity, type SavedProduct, type SavedItem } from "@tracer/core";
import { populateSavedConfetti } from "./confetti";
import { formatMoney, type Money } from "@tracer/core";
import { configuredBaseUrl, defaultDashboardBaseUrl } from "./config";
import { CollectionsView } from './collectionsView';
import { collectionsKey } from './collections';

type PopupState = "watchlist" | "detecting" | "empty" | "items" | "settings";

const popupModuleStartedAt = performance.now();
const savedPriceDropOverrides = (() => {
  const overrides = new Map<string, Money>();
  try {
    const configured = JSON.parse(import.meta.env.VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES) as Record<string, Partial<Money>>;
    for (const [id, price] of Object.entries(configured)) {
      if (Number.isInteger(price?.amountMinor) && price.amountMinor! > 0 && typeof price.currency === 'string') {
        overrides.set(id, { amountMinor: price.amountMinor!, currency: price.currency });
      }
    }
  } catch {
    // An invalid local demo configuration must not affect the saved list.
  }
  return overrides;
})();
function displaySavedPriceDrop(item: SavedItem): SavedItem {
  if (item.availability === 'out_of_stock') return { ...item, monitoringStatus: 'out_of_stock' };
  if (item.monitoringStatus === 'price_dropped' || item.monitoringStatus === 'out_of_stock' || item.monitoringStatus === 'unavailable') return item;
  const currentPrice = savedPriceDropOverrides.get(item.id);
  if (!currentPrice || !item.savedPrice) return item;
  if (currentPrice.currency !== item.savedPrice.currency) return item;
  const savingMinor = item.savedPrice.amountMinor - currentPrice.amountMinor;
  if (savingMinor <= 0) return item;
  return {
    ...item,
    currentPrice,
    priceDropAmount: { amountMinor: savingMinor, currency: currentPrice.currency },
    monitoringStatus: 'price_dropped',
  };
}
const startupTraceEnabled = import.meta.env.MODE !== "production" || import.meta.env.VITE_TRACER_STARTUP_TRACE === true;
const startupStages: Array<{ name: string; start: number; end: number }> = [];
let startupUsableLogged = false;
function traceStartupStage(name: string, start: number, end = performance.now()): void {
  if (!startupTraceEnabled) return;
  startupStages.push({ name, start, end });
  console.debug(`[Tracer startup] ${name}: ${(end - start).toFixed(1)}ms (+${(end - popupModuleStartedAt).toFixed(1)}ms)`);
}
traceStartupStage("popup module loaded", popupModuleStartedAt, popupModuleStartedAt);
function markPopupUsable(state: PopupState): void {
  if (!startupTraceEnabled || startupUsableLogged || state === "detecting") return;
  startupUsableLogged = true;
  const at = performance.now();
  traceStartupStage("popup usable", popupModuleStartedAt, at);
  console.groupCollapsed("[Tracer startup] trace");
  console.table(startupStages.map(({ name, start, end }) => ({
    stage: name,
    durationMs: Number((end - start).toFixed(1)),
    elapsedMs: Number((end - popupModuleStartedAt).toFixed(1)),
  })));
  console.groupEnd();
}

if (startupTraceEnabled && typeof requestAnimationFrame === "function") {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    traceStartupStage("first visible shell", popupModuleStartedAt);
  }));
}

// Page capture runs inside another tab and can be delayed by cold script
// injection, consent overlays, or a storefront that is still hydrating.
const pageCaptureTimeoutMs = 4_000;
const pageDetectionRetryDelaysMs = [300, 800];

const app = getElement<HTMLElement>("app");
const watchlistConfetti = getElement<HTMLElement>("watchlistConfetti");
const stateCloseButton = getElement<HTMLButtonElement>("stateClose");
const settingsToggle = getElement<HTMLButtonElement>("settingsToggle");
const menuToggle = getElement<HTMLButtonElement>("menuToggle");
const menuSettings = getElement<HTMLButtonElement>("menuSettings");
const popupBack = getElement<HTMLButtonElement>("popupBack");
const popupMenu = getElement<HTMLElement>("popupMenu");
const yourItemsMenu = getElement<HTMLButtonElement>("yourItemsMenu");
const itemsList = getElement<HTMLElement>("itemsList");
const itemsListViewport = getElement<HTMLElement>("itemsListViewport");
function updateListFades(): void {
  itemsListViewport.dataset.fadeTop = String(itemsList.scrollTop > 1);
  itemsListViewport.dataset.fadeBottom = String(
    itemsList.scrollHeight - itemsList.clientHeight - itemsList.scrollTop > 1,
  );
}
itemsList.addEventListener("scroll", updateListFades, { passive: true });
new ResizeObserver(updateListFades).observe(itemsList);
new MutationObserver(updateListFades).observe(itemsList, { childList: true, subtree: true });
const itemsCount = getElement<HTMLElement>("itemsCount");
const menuItemsCount = getElement<HTMLElement>("menuItemsCount");
const priceDropAlertsToggle = getElement<HTMLButtonElement>("priceDropAlertsToggle");
const monitoringToggle = getElement<HTMLButtonElement>("monitoringToggle");
const clearSavedItems = getElement<HTMLButtonElement>("clearSavedItems");
const clearSavedPill = getElement<HTMLElement>("clearSavedPill");
const clearSavedConfirmation = getElement<HTMLElement>("clearSavedConfirmation");
const clearSavedConfirmationMessage = getElement<HTMLElement>("clearSavedConfirmationMessage");
const cancelClearSaved = getElement<HTMLButtonElement>("cancelClearSaved");
const confirmClearSaved = getElement<HTMLButtonElement>("confirmClearSaved");
const stateTitle = getElement<HTMLElement>("stateTitle");
const stateCopy = getElement<HTMLElement>("stateCopy");
let currentState: PopupState = "detecting";
let dashboardBaseUrl = defaultDashboardBaseUrl;
let itemsReturnState: PopupState = "empty";
let settingsReturnState: PopupState = "empty";
let settingsReturnSegment: "saved" | "collections" = "saved";
let activeScanRunId = 0;
let savedCelebrationTimer = 0;
let monitoringEnabled = true;
let savedSyncAllowed = false;
const savedSyncToggle = document.getElementById('savedSyncToggle') as HTMLButtonElement;
const syncChoice = document.getElementById('syncChoice') as HTMLDialogElement;
const syncKeys = ['tracerSavedSyncChoice', 'tracerSavedSyncFailed'];
function describeSavedSync(stored: Record<string, unknown>) {
  const removing = stored.tracerSavedSyncChoice === 'removing';
  const failed = stored.tracerSavedSyncChoice === 'allow' && !!stored.tracerSavedSyncFailed;
  const notice = getElement('syncNotice');
  const detail = getElement('syncExplanation');
  notice.hidden = detail.hidden = !removing && !failed;
  notice.textContent = removing ? 'Removal pending' : failed ? 'Sync failed' : '';
  detail.textContent = removing
    ? 'Waiting to remove the server copy. Checks may continue until sync succeeds. Your list stays on this device.'
    : failed ? 'Couldn’t sync prices. Check the current price at the shop before buying.' : '';
  notice.title = detail.textContent;
}
const savedChoiceReady = chrome.storage.local.get(syncKeys).then(stored => {
  describeSavedSync(stored);
  savedSyncAllowed = stored.tracerSavedSyncChoice === 'allow';
  setSwitchValue(savedSyncToggle, savedSyncAllowed);
});

async function offerSavedChecks() {
  await savedChoiceReady;
  if (savedSyncAllowed || syncChoice.open) return;
  const stored = await chrome.storage.local.get('tracerSavedSyncChoice');
  if (stored.tracerSavedSyncChoice === undefined && !syncChoice.open) syncChoice.showModal();
}

async function changeSavedSync(allow: boolean) {
  const { tracerSavedSyncChoice: previous } = await chrome.storage.local.get('tracerSavedSyncChoice');
  // A second local-only choice cannot acknowledge an offline server deletion.
  if (allow || previous !== 'removing') {
    const choice = allow ? 'allow' : previous === 'allow' ? 'removing' : 'local';
    await chrome.storage.local.set({ tracerSavedSyncChoice: choice });
  }
  savedSyncAllowed = allow;
  setSwitchValue(savedSyncToggle, allow);
  if (syncChoice.open) syncChoice.close();
  void chrome.storage.local.get(syncKeys).then(describeSavedSync);
  if (currentState === 'items') collectionsView.refresh();
}

savedSyncToggle.addEventListener('click', () => {
  if (savedSyncAllowed) void changeSavedSync(false);
  else syncChoice.showModal();
});
getElement('allowSavedSync').addEventListener('click', () => void changeSavedSync(true));
getElement('keepSavedLocal').addEventListener('click', () => void changeSavedSync(false));
let savedItemCount = 0;

let savedProduct: SavedProduct | null = null;
let savedImageCandidates: string[] = [];
let savedImageIndex = 0;
let savedProductImagesReady = Promise.resolve();
let resolveSavedProductImages: (() => void) | null = null;
let activeProductTabId: number | null = null;
let activeProductPageUrl: string | null = null;
let pendingProductImages: { tabId: number; pageUrl: string; candidates: string[] } | null = null;
const savedImagePreloads = new Map<string, HTMLImageElement>();
const savedTab = getElement<HTMLButtonElement>('savedTab');
const collectionsTab = getElement<HTMLButtonElement>('collectionsTab');
const saveToTracer = getElement<HTMLButtonElement>('saveToTracer');
const watchFeedback = getElement<HTMLElement>('watchFeedback');
const collectionsView = new CollectionsView({
  app, list: itemsList, count: itemsCount, savedTab, collectionsTab,
  request: async <T>(action: string, payload: Record<string, unknown> = {}): Promise<T> => {
    const response = await chrome.runtime.sendMessage({ type: `TRACER_COLLECTIONS_${action}`, ...payload }) as { ok: boolean; result: T; error?: string };
    if (!response?.ok) throw new Error(response?.error || 'Collections are unavailable. Please try again.');
    return response.result;
  },
  watchlist: watchlistRequest,
  showItems: () => {
    renderState('items', 'Your items', '');
  },
  renderProduct: renderSavedProduct,
  displayItem: displaySavedPriceDrop,
  updateCount: count => { savedItemCount = count; updateMenuItemsCount(); if (count) void offerSavedChecks(); },
  monitoringEnabled: () => monitoringEnabled && savedSyncAllowed,
});
app.dataset.collectionsEnabled = 'true';
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && syncKeys.some(key => changes[key])) void chrome.storage.local.get(syncKeys).then(describeSavedSync);
  if (area === 'local' && (changes.tracerWatchlistV1 || changes[collectionsKey])) collectionsView.refresh();
});
traceStartupStage("popup DOM bindings ready", popupModuleStartedAt);
savedTab.addEventListener('click', () => { void showSavedItems(); });
collectionsTab.addEventListener('click', () => { void collectionsView.showCollections(); });
getElement('viewSaved').addEventListener('click', () => { itemsReturnState = 'watchlist'; void showSavedItems(); });
getElement('continueBrowsing').addEventListener('click', () => window.close());
getElement('emptyContinueBrowsing').addEventListener('click', () => window.close());
saveToTracer.addEventListener('click', () => { void saveCurrentProduct(); });
chrome.runtime.onMessage?.addListener((message, sender) => {
  const senderTabId = sender.tab?.id;
  if (
    message?.type !== 'TRACER_PRODUCT_IMAGES_READY' ||
    activeProductTabId === null ||
    activeProductPageUrl === null ||
    senderTabId === undefined ||
    senderTabId !== activeProductTabId ||
    message.pageUrl !== activeProductPageUrl ||
    !Array.isArray(message.imageCandidates)
  ) return;

  const candidates = message.imageCandidates.filter((candidate: unknown): candidate is string => typeof candidate === 'string');
  if (startupTraceEnabled && typeof message.imageExtractionMs === 'number') {
    const deliveredAt = performance.now();
    traceStartupStage('image candidate extraction + ranking (content script)', deliveredAt - message.imageExtractionMs, deliveredAt);
  }
  pendingProductImages = { tabId: senderTabId, pageUrl: activeProductPageUrl, candidates };
  if (savedProduct) {
    applyRankedProductImages(candidates);
    resolveSavedProductImages?.();
    resolveSavedProductImages = null;
  }
});

const preferencesStartedAt = performance.now();
const preferencesReady = chrome.storage.sync.get([
  "dashboardBaseUrl",
  "priceDropAlertsEnabled",
  "monitoringEnabled",
]).then((stored) => {
  dashboardBaseUrl = configuredBaseUrl(stored.dashboardBaseUrl, defaultDashboardBaseUrl);
  setSwitchValue(priceDropAlertsToggle, stored.priceDropAlertsEnabled !== false);
  monitoringEnabled = stored.monitoringEnabled !== false;
  setSwitchValue(monitoringToggle, monitoringEnabled);
  traceStartupStage("settings read", preferencesStartedAt);
});

void scanActiveTab();

stateCloseButton.addEventListener("click", () => {
  window.close();
});
settingsToggle.addEventListener("click", openSettings);
menuToggle.addEventListener("click", () => { popupMenu.hidden = !popupMenu.hidden; menuToggle.setAttribute("aria-expanded", String(!popupMenu.hidden)); });
yourItemsMenu.addEventListener("click", openItems);
menuSettings.addEventListener("click", openSettings);
getElement<HTMLButtonElement>("menuHelp").addEventListener("click", async () => {
  popupMenu.hidden = true;
  menuToggle.setAttribute("aria-expanded", "false");
  await preferencesReady;
  openExtensionUrl(new URL("/contact", dashboardBaseUrl).href);
});
popupBack.addEventListener("click", navigateBack);
priceDropAlertsToggle.addEventListener("click", () => {
  void toggleSetting(priceDropAlertsToggle, "priceDropAlertsEnabled");
});
monitoringToggle.addEventListener("click", () => {
  void toggleSetting(monitoringToggle, "monitoringEnabled");
});
clearSavedItems.addEventListener("click", showClearSavedConfirmation);
cancelClearSaved.addEventListener("click", () => {
  hideClearSavedConfirmation();
  clearSavedItems.focus();
});
clearSavedConfirmation.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !confirmClearSaved.disabled) {
    hideClearSavedConfirmation();
    clearSavedItems.focus();
  }
});
confirmClearSaved.addEventListener("click", () => { void clearAllSavedItems(); });

async function scanActiveTab(): Promise<void> {
  const runId = ++activeScanRunId;
  const scanStartedAt = performance.now();
  activeProductTabId = null;
  activeProductPageUrl = null;
  pendingProductImages = null;
  savedProduct = null;
  savedImageCandidates = [];
  savedImageIndex = 0;
  savedProductImagesReady = Promise.resolve();
  resolveSavedProductImages = null;
  renderState("detecting", "Finding your item...", "This usually takes a moment.\nHang tight.");

  try {
    const activeTabQueryStartedAt = performance.now();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    traceStartupStage("active tab query", activeTabQueryStartedAt);

    if (runId !== activeScanRunId) return;

    if (!tab?.id || !isScannableTabUrl(tab.url)) {
      renderState(
        "empty",
        "Nothing to save here",
        "Open Tracer on a product page to save it for later.",
      );
      return;
    }
    // Skip sensitive pages before injecting any product lookup script.
    if (isCheckoutPage(tab.url, tab.title)) {
      renderState("empty", "Nothing to save here", "Open Tracer on a product page to save it for later.");
      return;
    }
    activeProductTabId = tab.id;
    activeProductPageUrl = tab.url ?? null;
    const savedItemsStartedAt = performance.now();
    const savedItemsPromise = watchlistRequest<SavedItem[]>('LIST').catch(() => []);
    // Only retry pages where product data may still be loading.
    const retryDelays = isLikelyProductTab(tab.url, tab.title) || tab.status === "loading"
      ? pageDetectionRetryDelaysMs : [];
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      if (attempt > 0) {
        const delayMs = retryDelays[attempt - 1]!;
        await new Promise<void>((resolve) => window.setTimeout(resolve, delayMs));
        if (runId !== activeScanRunId) return;
      }
      const productScanStartedAt = performance.now();
      const productWasFound = await offerSaveProduct(
        tab.id,
        runId,
        attempt === 0,
        savedItemsPromise,
        savedItemsStartedAt,
      );
      traceStartupStage(attempt === 0 ? "product-first extraction + saved-state lookup" : `product extraction retry after ${retryDelays[attempt - 1]}ms`, productScanStartedAt);
      if (productWasFound) return;
    }
    if (runId === activeScanRunId) {
      renderState("empty", "Nothing to save here", "Open Tracer on a product page to save it for later.");
    }
  } catch {
    if (runId === activeScanRunId) {
      renderState("empty", "Nothing to save here", "Open Tracer on a product page to save it for later.");
    }
  } finally {
    if (runId === activeScanRunId) void refreshSavedCount();
    traceStartupStage("startup detection path", scanStartedAt);
  }
}

function renderState(state: PopupState, title: string, copy: string): void {
  if (state !== 'items') collectionsView.leave();
  currentState = state;
  app.dataset.screen = state;
  app.dataset.retryable = "false";
  stateTitle.textContent = title;
  stateCopy.textContent = copy;
  stateCloseButton.textContent = "Maybe later";

  app.dataset.celebrate = "false";
  if (startupTraceEnabled && typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => markPopupUsable(state));
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timeoutId);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

function refreshSavedCount(): Promise<void> {
  return watchlistRequest<SavedItem[]>('LIST').then((items) => {
    savedItemCount = items.length;
    updateMenuItemsCount();
    if (savedItemCount) void offerSavedChecks();
  }).catch(() => undefined);
}

function updateMenuItemsCount(): void {
  menuItemsCount.textContent = `(${savedItemCount})`;
}

function openExtensionUrl(url: string): void {
  void chrome.tabs.create({ url });
}

function openItems(): void {
  popupMenu.hidden = true;
  menuToggle.setAttribute("aria-expanded", "false");

  activeScanRunId += 1;

  if (currentState !== "items") itemsReturnState = currentState;
  void showSavedItems();
}

function openSettings(): void {
  popupMenu.hidden = true;
  menuToggle.setAttribute("aria-expanded", "false");
  settingsToggle.setAttribute("aria-expanded", "true");
  activeScanRunId += 1;

  if (currentState !== "settings") {
    settingsReturnState = currentState;
    settingsReturnSegment = currentState === "items" && collectionsTab.getAttribute("aria-pressed") === "true"
      ? "collections" : "saved";
  }

  renderState("settings", "Settings", "");
}

function closeSettings(): void {
  popupMenu.hidden = true;
  menuToggle.setAttribute("aria-expanded", "false");
  settingsToggle.setAttribute("aria-expanded", "false");
  hideClearSavedConfirmation();
  const returnState = settingsReturnState;
  renderState(returnState, "", "");

  if (returnState === 'items' && settingsReturnSegment === 'collections') {
    void collectionsView.restore();
    return;
  }

  if (returnState === "items" && settingsReturnSegment === "saved") {
    void showSavedItems();
    return;
  }

  if (returnState === "detecting") {
    void scanActiveTab();
  }
}

function setSwitchValue(toggle: HTMLButtonElement, enabled: boolean): void {
  toggle.setAttribute("aria-checked", String(enabled));
}

async function toggleSetting(
  toggle: HTMLButtonElement,
  key: "priceDropAlertsEnabled" | "monitoringEnabled",
): Promise<void> {
  const previous = toggle.getAttribute("aria-checked") === "true";
  const next = !previous;
  setSwitchValue(toggle, next);

  try {
    await chrome.storage.sync.set({ [key]: next });
    if (key === "monitoringEnabled") {
      monitoringEnabled = next;
      if (currentState === 'items') collectionsView.refresh();
    }
  } catch {
    setSwitchValue(toggle, previous);
  }
}

function showClearSavedConfirmation(): void {
  clearSavedConfirmationMessage.textContent = "This can’t be undone.";
  clearSavedConfirmationMessage.dataset.error = "false";
  clearSavedPill.dataset.confirming = "true";
  clearSavedItems.setAttribute("aria-expanded", "true");
  clearSavedItems.inert = true;
  clearSavedConfirmation.inert = false;
  confirmClearSaved.focus();
}

function hideClearSavedConfirmation(): void {
  clearSavedPill.dataset.confirming = "false";
  clearSavedItems.setAttribute("aria-expanded", "false");
  clearSavedItems.inert = false;
  clearSavedConfirmation.inert = true;
  confirmClearSaved.disabled = false;
  cancelClearSaved.disabled = false;
  clearSavedItems.disabled = false;
  clearSavedConfirmationMessage.dataset.error = "false";
}

async function clearAllSavedItems(): Promise<void> {
  if (clearSavedItems.disabled || confirmClearSaved.disabled) return;
  clearSavedItems.disabled = true;
  confirmClearSaved.disabled = true;
  cancelClearSaved.disabled = true;
  clearSavedItems.setAttribute("aria-busy", "true");
  try {
    await watchlistRequest<void>('CLEAR');
    savedItemCount = 0;
    updateMenuItemsCount();
    if (savedProduct && settingsReturnState === 'watchlist') {
      getElement('watchHeading').textContent = 'Save for later.';
      saveToTracer.textContent = 'Save to Tracer';
      saveToTracer.dataset.status = 'ready';
      saveToTracer.disabled = false;
      watchFeedback.textContent = '';
      renderSavedProduct(getElement('watchProduct'), savedProduct, true);
    }
    hideClearSavedConfirmation();
  } catch (error) {
    console.error("Tracer could not clear saved items", error);
    clearSavedConfirmationMessage.textContent = "Couldn’t clear saved items. Try again.";
    clearSavedConfirmationMessage.dataset.error = "true";
    confirmClearSaved.disabled = false;
    cancelClearSaved.disabled = false;
  } finally {
    clearSavedItems.disabled = false;
    clearSavedItems.setAttribute("aria-busy", "false");
  }
}

function navigateBack(): void {
  popupMenu.hidden = true;
  menuToggle.setAttribute("aria-expanded", "false");

  if (currentState === 'items' && collectionsView.back()) return;

  if (currentState === "settings") {
    closeSettings();
    return;
  }

  if (currentState === "items") {
    const returnState = itemsReturnState;
    renderState(returnState, "", "");
    if (returnState === "detecting") {
      void scanActiveTab();
    }
  }
}

function isScannableTabUrl(value: string | undefined): boolean {
  if (!value) {
    return false;
  }

  return (
    value.startsWith("https://") ||
    value.startsWith("http://localhost:") ||
    value.startsWith("http://127.0.0.1:")
  );
}

function isLikelyProductTab(rawUrl: string | undefined, title: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) return false;
    return /\/(?:products?|productpage(?:\.|\/)|dp\/|p\/)/i.test(url.pathname) ||
      /\bproduct\b/i.test(title ?? "");
  } catch {
    return false;
  }
}

function isCheckoutPage(rawUrl: string | undefined, title: string | undefined): boolean {
  if (!rawUrl) return true;
  try {
    return /(?:^|[/_-])(?:checkout|cart|orders?|confirmation|thank[-_]?you|receipt|payment)(?:[/_-]|$)/i.test(new URL(rawUrl).pathname) ||
      /(?:order confirmation|thank you for your order|order #)/i.test(title ?? "");
  } catch {
    return true;
  }
}

function dedupeSavedImageCandidates(candidates: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (!value) continue;
    const identity = productImageIdentity(value);
    if (seen.has(identity)) continue;
    seen.add(identity);
    unique.push(value);
  }
  return unique;
}

function applyRankedProductImages(candidates: string[]): void {
  if (!savedProduct) return;
  const selectedIdentity = savedProduct.imageUrl ? productImageIdentity(savedProduct.imageUrl) : null;
  savedImageCandidates = dedupeSavedImageCandidates([
    savedProduct.imageUrl,
    ...candidates,
  ]);
  preloadSavedImages(savedImageCandidates);
  if (!savedProduct.imageUrl && savedImageCandidates[0]) {
    savedProduct = { ...savedProduct, imageUrl: savedImageCandidates[0] };
  }
  const selectedIndex = selectedIdentity
    ? savedImageCandidates.findIndex((url) => productImageIdentity(url) === selectedIdentity)
    : -1;
  savedImageIndex = selectedIndex >= 0 ? selectedIndex : 0;

  // Keep the initial image visible while allowing the ranked alternatives to
  // appear as soon as they're ready. Never interrupt an in-flight save.
  if (
    currentState === 'watchlist' &&
    saveToTracer.dataset.status !== 'saving' &&
    saveToTracer.dataset.status !== 'saved'
  ) {
    renderSavedProduct(getElement('watchProduct'), savedProduct, !saveToTracer.disabled);
  }
}

function preloadSavedImages(candidates: string[]): void {
  for (const url of candidates) {
    if (savedImagePreloads.has(url)) continue;
    const image = document.createElement('img');
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.fetchPriority = 'low';
    image.src = url;
    savedImagePreloads.set(url, image);
  }
}

function getElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);

  if (!element) {
    throw new Error(`Missing popup element: ${id}`);
  }

  return element as T;
}


async function watchlistRequest<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const response = await chrome.runtime.sendMessage({type: `TRACER_WATCHLIST_${type}`, ...payload}) as {ok:boolean; result:T; error?:string};
  if (!response?.ok) throw new Error(response?.error || 'Saved items are unavailable. Please try again.');
  return response.result;
}

async function offerSaveProduct(
  tabId: number,
  runId: number,
  injectCapture = true,
  savedItemsPromise?: Promise<SavedItem[]>,
  savedItemsStartedAt?: number,
): Promise<boolean> {
  try {
    if (injectCapture) {
      const injectionStartedAt = performance.now();
      await withTimeout(
        chrome.scripting.executeScript({ target: { tabId }, files: ["watchlistCapture.js"] }),
        pageCaptureTimeoutMs,
        "Product scan timed out.",
      );
      traceStartupStage("watchlist content-script injection", injectionStartedAt);
    }
    const extractionStartedAt = performance.now();
    const response = await withTimeout(chrome.tabs.sendMessage(tabId, {type:'TRACER_EXTRACT_SAVED_PRODUCT'}), pageCaptureTimeoutMs, 'Product scan timed out.') as {
      product: SavedProduct | null;
      pageUrl: string;
      imageCandidates?: string[];
      imageCandidatesPending?: boolean;
    };
    traceStartupStage("product-content-script response", extractionStartedAt);
    if (runId !== activeScanRunId) return true;
    if (!response?.product) return false;
    if (response.pageUrl !== activeProductPageUrl) return false;
    const capturePageIsCurrent = await isCurrentProductPage(tabId, response.pageUrl);
    if (runId !== activeScanRunId) return true;
    if (!capturePageIsCurrent) return false;
    savedProduct = response.product;
    savedImageCandidates = dedupeSavedImageCandidates([
      savedProduct.imageUrl,
      ...(response.imageCandidates ?? []),
    ]);
    preloadSavedImages(savedImageCandidates);
    savedImageIndex = Math.max(0, savedImageCandidates.indexOf(savedProduct.imageUrl ?? ''));
    if (!savedProduct.imageUrl && savedImageCandidates[0]) {
      savedProduct = { ...savedProduct, imageUrl: savedImageCandidates[0] };
    }
    if (
      pendingProductImages?.tabId === tabId &&
      pendingProductImages.pageUrl === activeProductPageUrl
    ) {
      applyRankedProductImages(pendingProductImages.candidates);
      pendingProductImages = null;
    } else if (response.imageCandidatesPending) {
      savedProductImagesReady = new Promise<void>((resolve) => {
        resolveSavedProductImages = resolve;
      });
    }
    const storageReadStartedAt = savedItemsStartedAt ?? performance.now();
    const savedItems = await (savedItemsPromise ?? watchlistRequest<SavedItem[]>('LIST').catch(() => []));
    traceStartupStage("saved-items storage read", storageReadStartedAt);
    if (runId !== activeScanRunId) return true;
    const renderPageIsCurrent = await isCurrentProductPage(tabId, response.pageUrl);
    if (runId !== activeScanRunId) return true;
    if (!renderPageIsCurrent) {
      savedProduct = null;
      return false;
    }
    const savedLookupStartedAt = performance.now();
    const alreadySaved = savedItems.some((item) =>
      normalizeSavedUrl(item.canonicalUrl) === normalizeSavedUrl(savedProduct!.canonicalUrl)
    );
    traceStartupStage("saved-state lookup", savedLookupStartedAt);
    renderSavedProduct(getElement('watchProduct'), savedProduct, !alreadySaved);
    saveToTracer.disabled = alreadySaved;
    saveToTracer.textContent = alreadySaved ? 'Already saved' : 'Save to Tracer';
    saveToTracer.dataset.status = alreadySaved ? 'existing' : 'ready';
    getElement('watchHeading').textContent = alreadySaved ? 'Already saved.' : 'Save for later.';
    watchFeedback.textContent = '';
    renderState('watchlist', '', '');
    return true;
  } catch { return false; }
}

async function saveCurrentProduct(): Promise<void> {
  if (!savedProduct) return;
  const saveRunId = activeScanRunId;
  saveToTracer.disabled = true;
  saveToTracer.textContent = 'Saving…';
  saveToTracer.dataset.status = 'saving';
  try {
    if (resolveSavedProductImages) {
      let timeoutId = 0;
      await Promise.race([
        savedProductImagesReady,
        new Promise<void>((resolve) => {
          timeoutId = window.setTimeout(resolve, pageCaptureTimeoutMs);
        }),
      ]);
      window.clearTimeout(timeoutId);
    }
    if (activeProductTabId === null || activeProductPageUrl === null || !(await isCurrentProductPage(activeProductTabId, activeProductPageUrl)) || saveRunId !== activeScanRunId || !savedProduct) {
      throw new Error('This page changed. Reopen Tracer to save the current item.');
    }
    const result = await watchlistRequest<{duplicate:boolean}>('SAVE', {product:savedProduct});
    if (!result.duplicate) {
      savedItemCount += 1;
      updateMenuItemsCount();
    }
    getElement('watchHeading').textContent = 'Saved.';
    renderSavedProduct(getElement('watchProduct'), savedProduct);
    saveToTracer.textContent = 'Saved';
    saveToTracer.dataset.status = 'saved';
    watchFeedback.textContent = 'Find it in Your items → Saved.';
    void offerSavedChecks();
    window.clearTimeout(savedCelebrationTimer);
    populateSavedConfetti(watchlistConfetti);
    app.dataset.celebrate = 'true';
    savedCelebrationTimer = window.setTimeout(() => {
      if (currentState === 'watchlist') app.dataset.celebrate = 'false';
      watchlistConfetti.replaceChildren();
    }, 3_100);
  } catch (error) {
    watchFeedback.textContent = error instanceof Error ? error.message : 'Could not save this item.';
    saveToTracer.disabled = false;
    saveToTracer.textContent = 'Try saving again';
    saveToTracer.dataset.status = 'ready';
  }
}

async function isCurrentProductPage(tabId: number, pageUrl: string): Promise<boolean> {
  try { return (await chrome.tabs.get(tabId)).url === pageUrl; } catch { return false; }
}

function renderSavedProduct(
  container: HTMLElement,
  item: SavedProduct | SavedItem,
  showImagePicker = false,
): void {
  container.replaceChildren();
  container.dataset.hasImage = String(Boolean(item.imageUrl));
  if (item.imageUrl) {
    const image = document.createElement('img');
    image.src = item.imageUrl;
    image.dataset.candidateUrl = item.imageUrl;
    image.alt = '';
    image.loading = showImagePicker ? 'eager' : 'lazy';
    image.decoding = 'async';
    image.fetchPriority = showImagePicker ? 'high' : 'auto';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => {
      if (showImagePicker && savedProduct) {
        const failedUrl = image.dataset.candidateUrl ?? image.currentSrc ?? image.src;
        const failedIdentity = productImageIdentity(failedUrl);
        const failedIndex = savedImageCandidates.findIndex((url) => productImageIdentity(url) === failedIdentity);
        savedImageCandidates = savedImageCandidates.filter((url) => productImageIdentity(url) !== failedIdentity);
        savedImageIndex = savedImageCandidates.length
          ? Math.min(Math.max(0, failedIndex), savedImageCandidates.length - 1)
          : 0;
        const nextImage = savedImageCandidates[savedImageIndex];
        if (nextImage) {
          savedProduct = { ...savedProduct, imageUrl: nextImage };
          image.dataset.candidateUrl = nextImage;
          image.src = nextImage;
        } else {
          delete savedProduct.imageUrl;
          image.remove();
          container.dataset.hasImage = 'false';
        }
      } else {
        image.remove();
        container.dataset.hasImage = 'false';
      }
    });
    if (showImagePicker && savedImageCandidates.length > 1) {
      const picker = document.createElement('div');
      picker.className = 'saved-image-picker';
      const previous = createImageArrow('previous');
      const next = createImageArrow('next');
      previous.addEventListener('click', () => selectSavedImage(-1));
      next.addEventListener('click', () => selectSavedImage(1));
      picker.append(previous, image, next);
      container.append(picker);
    } else {
      container.append(image);
    }
  }
  const copy = document.createElement('div');
  copy.className = 'saved-copy';
  const title = document.createElement('strong');
  title.textContent = item.name;
  const retailer = document.createElement('p');
  retailer.textContent = item.retailer;
  copy.append(title, retailer);
  const displayPrice = 'currentPrice' in item && item.currentPrice
    ? item.currentPrice
    : item.savedPrice;
  if (displayPrice) {
    const price = document.createElement('p');
    price.className = 'saved-price';
    price.textContent = `${formatMoney(displayPrice)} · ${'monitoringStatus' in item && (item.monitoringStatus === 'unavailable' || item.monitoringStatus === 'out_of_stock') ? 'last checked price' : 'currentPrice' in item && item.currentPrice ? 'current price' : 'price when saved'}`;
    copy.append(price);
  }
  if ('monitoringStatus' in item) {
    const status = document.createElement('p');
    status.className = 'saved-monitoring-status';
    const outOfStock = item.monitoringStatus === 'out_of_stock' || item.availability === 'out_of_stock';
    const dropped = !outOfStock && item.monitoringStatus === 'price_dropped' && item.priceDropAmount;
    const monitoringState = !monitoringEnabled || !savedSyncAllowed
      ? 'off'
      : outOfStock
        ? 'out_of_stock'
      : dropped
        ? 'alert'
        : item.monitoringStatus === 'watching'
          ? 'watching'
          : 'unavailable';
    status.dataset.state = monitoringState;
    status.textContent = monitoringState === 'off'
      ? '● Price watching is off'
      : outOfStock
      ? '● Out of stock'
      : dropped
      ? `● Price dropped ${formatMoney(item.priceDropAmount!)}`
      : item.monitoringStatus === 'unavailable' ? '● Unable to check price' : '● Watching for price drops';
    copy.append(status);
  }
  container.append(copy);
}

function createImageArrow(direction: 'previous' | 'next'): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `saved-image-arrow saved-image-arrow--${direction}`;
  button.setAttribute('aria-label', `${direction === 'previous' ? 'Previous' : 'Next'} product image`);
  button.innerHTML = `
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="${direction === 'previous' ? 'm12 5-5 5 5 5' : 'm8 5 5 5-5 5'}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;
  return button;
}

function selectSavedImage(offset: -1 | 1): void {
  if (!savedProduct || savedImageCandidates.length < 2) return;
  savedImageIndex = (savedImageIndex + offset + savedImageCandidates.length) % savedImageCandidates.length;
  const selectedImage = savedImageCandidates[savedImageIndex];
  if (!selectedImage) return;
  savedProduct = { ...savedProduct, imageUrl: selectedImage };
  const image = getElement('watchProduct').querySelector<HTMLImageElement>('.saved-image-picker img');
  if (!image) {
    renderSavedProduct(getElement('watchProduct'), savedProduct, true);
    return;
  }
  image.dataset.candidateUrl = selectedImage;
  image.src = selectedImage;
}

function showSavedItems(): Promise<void> {
  return collectionsView.showSaved(true);
}

if (chrome.runtime.id) void mountGrowth().catch(() => undefined);
