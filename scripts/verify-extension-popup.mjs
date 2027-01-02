import assert from 'node:assert/strict';
import process from 'node:process';
import { readFile, readdir } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import vm from 'node:vm';
import { parseHTML } from 'linkedom/worker';

const { URL, URLSearchParams, setTimeout, clearTimeout, performance, console } = globalThis;
const output = process.argv[3] ?? 'release';
assert.match(output, /^(?:release|dist(?:-[a-z0-9_-]+)?)$/);
const directory = new URL(process.argv[2] === '--staged'
  ? `../apps/extension/.${output}-next/`
  : '../apps/extension/release/', import.meta.url);
const read = file => readFile(new URL(file, directory), 'utf8');
const files = await readdir(directory, { recursive: true });
const manifest = JSON.parse(await read('manifest.json'));
assert.equal(manifest.content_scripts, undefined, 'No listener should be installed on every page');
assert.equal(manifest.default_locale, undefined);
assert.equal(manifest.name, 'Tracer');
assert.deepEqual(files.filter(file => file.endsWith('.js')).sort(), [
  'background.js', 'popup.js', 'savedMonitoringCapture.js', 'watchlistCapture.js',
]);
for (const file of files) {
  assert.doesNotMatch(file, /_locales|arabic|purchas|genericCapture|contentScript/i);
  if (/\.(?:html|js|css|json)$/.test(file)) {
    assert.doesNotMatch(await read(file), /[\u0600-\u06ff]|arabic|purchas|protectedTab|already bought|growthGuide|growthOptions|growthReview|TRACER_MILESTONE|\/api\/growth|TRACER_SCAN_PAGE|TRACER_SYNC_OPPORTUNITIES|\/api\/(?:opportunities|dashboard)/i, file);
  }
}

// Run the production popup with an existing installation on an order URL.
// Even a non-English browser must see only Saved and Collections.
const { document, window } = parseHTML(await read('popup.html'));
for (const node of document.querySelectorAll('img[src], link[href], script[src]')) {
  const path = (node.getAttribute('src') ?? node.getAttribute('href')).replace(/^\//, '');
  assert.ok(files.includes(path), 'Missing popup asset: ' + path);
}
const get = id => document.getElementById(id);
const item = {
  id:'item', name:'Desk lamp', retailer:'Example', retailerId:'shop',
  canonicalUrl:'https://shop.example.com/product/lamp', savedAt:'2026-09-01T00:00:00Z', status:'saved',
};
const messages = [];
const attempts = [];
const forbid = name => () => { attempts.push(name); throw new Error(name); };
const chrome = {
  i18n: { getUILanguage: () => 'ar-SA' },
  tabs: { query: async () => [{id: 8, url:'https://shop.example.com/orders/123'}], sendMessage: forbid('tabs.sendMessage') },
  scripting: {executeScript: forbid('executeScript')},
  storage: {
    sync: {get:async () => ({})}, onChanged:{addListener:() => {}},
    local: {get:async () => ({tracerSavedSyncChoice:'local', tracerPendingPurchases:[{id:'inactive'}]}), set:forbid('local.set')},
  },
  runtime: {
    id: 'test', onMessage: {addListener:() => {}},
    sendMessage: async ({type}) => {
      messages.push(type);
      if (type === 'TRACER_WATCHLIST_LIST') return {ok:true, result:[item]};
      if (type === 'TRACER_COLLECTIONS_SNAPSHOT') return {ok:true, result:{items:[item], collections:[]}};
      if (type === 'TRACER_WATCHLIST_MONITOR') return {ok:true};
      throw new Error(type);
    },
  },
};
const observer = class { observe() {} };
new vm.Script(await read('popup.js'), {filename:`${output}/popup.js`}).runInNewContext({
  chrome, window, document, fetch:forbid('fetch'), MutationObserver:observer, ResizeObserver:observer,
  URL, URLSearchParams, setTimeout, clearTimeout, performance, console,
});
await settle();
assert.equal(document.documentElement.lang, 'en-GB');
assert.equal(get('app').dataset.screen, 'empty');
get('yourItemsMenu').click();
await settle();
function verifyTabs(active) {
  const tabs = Array.from(document.querySelectorAll('.items-segments > *'));
  assert.deepEqual(tabs.map(tab => [tab.id, tab.textContent, tab.getAttribute('aria-pressed')]), [
    ['savedTab', 'Saved', String(active === 'savedTab')],
    ['collectionsTab', 'Collections', String(active === 'collectionsTab')],
  ]);
}
verifyTabs('savedTab');
assert.match(get('itemsList').textContent, /Desk lamp/);
get('collectionsTab').click();
await settle();
verifyTabs('collectionsTab');
assert.match(get('itemsList').textContent, /Start a collection/);
get('menuSettings').click();
assert.equal(get('app').dataset.screen, 'settings');
assert.doesNotMatch(document.body.textContent, /[\u0600-\u06ff]|purchas|protected|already bought/i);
get('popupBack').click();
await settle();
verifyTabs('collectionsTab');
get('savedTab').click();
await settle();
verifyTabs('savedTab');
assert.match(get('itemsList').textContent, /Desk lamp/);
assert.ok(messages.every(type => /^(?:TRACER_WATCHLIST_(?:LIST|MONITOR)|TRACER_COLLECTIONS_SNAPSHOT)$/.test(type)));
assert.deepEqual(attempts, []);
console.log('Verified the packaged English popup, Saved and Collections, with no order scan or legacy writes.');
