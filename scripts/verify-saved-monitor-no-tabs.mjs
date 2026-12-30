import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom/worker';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import process from 'node:process';
const { URL, URLSearchParams, atob, btoa, AbortSignal, TextDecoder, TextEncoder, Event, Response, setTimeout, clearTimeout, console, performance, structuredClone } = globalThis;
import { webcrypto } from 'node:crypto';

// Exercise the actual release worker and its alarm/message entry points without
// giving it any API capable of creating or navigating a browser tab.
const source = await readFile(new URL('../apps/extension/release/background.js', import.meta.url), 'utf8');
const listeners = {};
const event = (name) => ({ addListener: (fn) => (listeners[name] ??= []).push(fn) });
const price = (amountMinor) => ({ amountMinor, currency: 'GBP' });
const saved = Array.from({ length: 8 }, (_, n) => ({ id: `saved-${n}`, name: `Silver Bracelet ${n}`, retailer: 'Example', retailerId: 'store_shop-example-com', canonicalUrl: `https://shop.example.com/products/bracelet-${n}`, savedAt: '2026-10-08T09:00:00.000Z', savedPrice: price(3500), currentPrice: price(3500), monitoringStatus: 'watching', status: 'saved' }));
const local = { tracerWatchlistV1: saved };
const session = { tracerSavedMonitorReadyAt: Date.now() - 1 };
const storage = (data) => ({ get: async () => structuredClone(data), set: async (update) => Object.assign(data, structuredClone(update)), setAccessLevel: async () => {} });
const changes = [];
const clearedAlarms = [];
const createdAlarms = [];
const alerts = [];
const calls = [];
const forbidden = (name) => async (...args) => { changes.push({ name, args }); throw new Error(`Unexpected browser mutation: ${name}`); };
let failure = false;
const chrome = {
  storage: { local: storage(local), session: storage(session), sync: storage({ monitoringEnabled: true, priceDropAlertsEnabled: true }), onChanged: event('storage') },
  runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), getURL: (path) => `chrome-extension://test/${path}` },
  alarms: { onAlarm: event('alarm'), clear: async name => clearedAlarms.push(name), create: async name => createdAlarms.push(name) },
  notifications: { onClicked: event('notificationClick'), create: async (...args) => alerts.push(args) },
  tabs: { onRemoved: event('removed'), onUpdated: event('updated'), onActivated: event('activated'), query: async () => [],
    create: forbidden('tabs.create'), update: forbidden('tabs.update'), remove: forbidden('tabs.remove') },
  windows: { create: forbidden('windows.create'), update: forbidden('windows.update') },
  action: { openPopup: forbidden('action.openPopup'), setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
};
const context = vm.createContext({ chrome, URL, URLSearchParams, atob, btoa, AbortSignal, TextDecoder, TextEncoder, Event, Response, setTimeout, clearTimeout, console, crypto: webcrypto, performance,
  navigator: { locks: { request: async (_name, run) => run() } },
  fetch: async (url, options) => {
    calls.push(url);
    if (failure) throw new Error('offline');
    assert.equal(new URL(url).pathname, '/api/saved-watchlist');
    assert.equal(new URL(url).protocol, 'https:');
    assert.equal(options.method, 'PUT');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.match(options.headers['x-tracer-user-id'], /^[a-f0-9]{64}$/);
    const { items, monitoringEnabled } = JSON.parse(options.body);
    if (local.tracerSavedSyncChoice === 'removing') {
      assert.equal(monitoringEnabled, true, 'Removing saved watches preserves the account monitoring preference');
      assert.deepEqual(items, []);
      return Response.json({ items: [] });
    }
    assert.equal(monitoringEnabled, true);
    assert.equal(items.length, saved.length);
    return Response.json({ items: items.map(item => ({
      ...item, currentPrice: price(2500), lastCheckedAt: '2026-10-09T09:00:00.000Z',
      monitoringStatus: 'price_dropped', availability: 'in_stock',
    })) });
  },
});
try { new vm.Script(source, { filename: 'release/background.js' }).runInContext(context); }
catch (error) { console.error(error.message); process.exit(1); }
const settle = async (predicate) => {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Worker check did not complete');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const request = () => new Promise((resolve, reject) => {
  const handler = listeners.message.find((fn) => fn({ type: 'TRACER_WATCHLIST_LIST' }, { url: chrome.runtime.getURL('popup.html') }, () => {}));
  if (!handler) return reject(new Error('Missing watchlist message listener'));
  handler({ type: 'TRACER_WATCHLIST_MONITOR' }, { url: chrome.runtime.getURL('popup.html') }, resolve);
});
// An old content script may still be present in a tab after an update.
const inactive = [{ id: 'kept-locally' }];
local.tracerPendingPurchases = structuredClone(inactive);
for (const message of ['TRACER_PURCHASE_PAGE_CANDIDATE','TRACER_PROTECT_PURCHASE','TRACER_SYNC_OPPORTUNITIES','TRACER_FLUSH_PENDING_PURCHASES','TRACER_CHECK_PURCHASE_PROTECTION','TRACER_GET_CACHED_PAGE_SCAN']) {
  for (const listener of listeners.message) {
    assert.equal(listener({type: message}, {url:chrome.runtime.getURL('popup.html')}, () => assert.fail(message)), false);
  }
}
listeners.installed[0]({reason:'update'});
listeners.alarm[0]({name:'TRACER_OPPORTUNITY_SYNC', scheduledTime: Date.now()});
listeners.updated[0](42, {status:'complete'}, {id:42, url:'https://shop.example.com/orders/123'});
await settle(() => createdAlarms.length > 0);
assert.deepEqual(clearedAlarms, ['TRACER_OPPORTUNITY_SYNC']);
assert.deepEqual(createdAlarms, ['TRACER_SAVED_ITEM_MONITOR']);
assert.deepEqual(local.tracerPendingPurchases, inactive);
assert.deepEqual(changes, []);
session.tracerSavedMonitorReadyAt = Date.now() - 1;
await request();
assert.equal(calls.length, 0, 'An upgrade must not send existing saves before consent');
local.tracerSavedSyncChoice = 'local';
await request();
assert.equal(calls.length, 0, 'A local-only list must remain private');
local.tracerSavedSyncChoice = 'allow';
listeners.alarm[0]({ name: 'TRACER_SAVED_ITEM_MONITOR', scheduledTime: Date.now() });
await settle(() => local.tracerWatchlistV1.every((item) => item.lastNotifiedPrice?.amountMinor === 2500));
assert.equal(calls.length, 1, 'The entire watchlist must sync in one API request');
assert.equal(alerts.length, 8);
assert.equal(local.tracerWatchlistV1.length, 8);
assert.deepEqual(changes, []);
await request();
assert.equal(alerts.length, 8, 'Repeated popup checks must not duplicate alerts');
failure = true;
assert.equal((await request()).ok, false);
assert.equal(local.tracerSavedSyncFailed, true);
assert.ok(local.tracerWatchlistV1.every(item => item.monitoringStatus === 'price_dropped'));
failure = false;
assert.ok(local.tracerWatchlistV1.every((item) => item.currentPrice.amountMinor === 2500), 'Offline checks must retain verified prices');
assert.deepEqual(changes, []);
const beforeStartup = calls.length;
listeners.startup[0]();
await new Promise((resolve) => setTimeout(resolve, 5));
assert.equal(calls.length, beforeStartup + 1, 'Startup must sync one snapshot');
listeners.alarm[0]({ name: 'TRACER_SAVED_ITEM_MONITOR', scheduledTime: Date.now() - 3_600_000 });
await new Promise((resolve) => setTimeout(resolve, 5));
assert.equal(calls.length, beforeStartup + 1, 'A stale restored alarm must not run');
assert.deepEqual(changes, []);
console.log(JSON.stringify({ bundle: 'release/background.js', savedItems: 8, alarmRequests: 1, alerts: 8, duplicateAlerts: 0, browserMutations: changes.length, offlinePricesPreserved: true, startupSynced: true, staleAlarmSkipped: true }));

local.tracerSavedSyncChoice = 'removing';
failure = true;
await request();
assert.equal(local.tracerSavedSyncChoice, 'removing');
failure = false;
await request();
assert.equal(local.tracerSavedSyncChoice, 'local');
assert.equal(local.tracerSavedSyncFailed, false);
assert.equal(local.tracerWatchlistV1.length, saved.length, 'Revocation must preserve local saves');
const afterRemoval = calls.length;
await request();
assert.equal(calls.length, afterRemoval);

assert.deepEqual(local.tracerPendingPurchases, inactive, 'Legacy local records stay untouched after saved-only sync');
const captureSource = await readFile(new URL('../apps/extension/release/savedMonitoringCapture.js', import.meta.url), 'utf8');
const { document } = parseHTML('<html><head><meta property="og:type" content="product"><meta property="og:title" content="Silver Bracelet 0"><meta property="product:price:currency" content="GBP"></head><body><main><h1>Silver Bracelet 0</h1><span data-product-price="25.00">£25</span></main></body></html>');
const beforeCapture = document.toString();
const captured = await new vm.Script(captureSource).runInNewContext({ document, location: { href: saved[0].canonicalUrl, hostname: 'shop.example.com' }, URL, URLSearchParams, performance, AbortSignal });
assert.equal(captured.savedPrice.amountMinor, 2500);
assert.equal(document.toString(), beforeCapture, 'Existing tab capture must not change the page');
console.log(JSON.stringify({ existingTabCaptureBundle: true, capturedPriceMinor: captured.savedPrice.amountMinor, pageUnchanged: true, runtimeListenersRequired: false }));
