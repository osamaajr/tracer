import { matchesSavedIdentity, extractSavedProduct, extractZaraSavedProduct, frasersProductId, normalizeSavedUrl, type SavedProduct } from "@tracer/core";
import { parseHTML } from "linkedom/worker";

const maxPageBytes = 2_000_000;

/** Read retailer data without creating, navigating, or activating browser tabs. */
export async function checkSavedProductPrice(
  item: SavedProduct,
  options: { fetchImpl?: typeof fetch; readOpenProduct?: (url: string) => Promise<SavedProduct | null> } = {},
): Promise<SavedProduct | null> {
  const url = normalizeSavedUrl(item.canonicalUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(15_000);
  try {
    const html = await requestPage(url, url, fetchImpl, signal, false);
    const product = extractSavedProduct(parseHTML(html).document as unknown as Document, url, { includeImage: false, savedSku: item.sku });
    if (matchesItem(item, product)) return product;
  } catch {
    // Some stores only expose product data through their application endpoint.
  }
  if (/(^|\.)zara\.com$/i.test(new URL(url).hostname)) {
    try {
      const ajaxUrl = new URL(url);
      ajaxUrl.searchParams.set("ajax", "true");
      const json = await requestPage(ajaxUrl.href, ajaxUrl.href, fetchImpl, signal, true);
      const product = extractZaraSavedProduct(JSON.parse(json), url);
      if (matchesItem(item, product)) return product;
    } catch {
      // An existing product tab may contain data rendered by the store's scripts.
    }
  }
  const product = await (options.readOpenProduct ? options.readOpenProduct(url) : readExistingProductTab(url, item)).catch(() => null);
  return matchesItem(item, product) ? product : null;
}

async function requestPage(url: string, expectedUrl: string, fetchImpl: typeof fetch, signal: AbortSignal, json: boolean): Promise<string> {
  for (let redirects = 0; redirects <= 4; redirects += 1) {
    const response = await fetchImpl(url, {
      credentials: "include", cache: "no-store", redirect: "manual", signal,
      headers: { accept: json ? "application/json" : "text/html,application/xhtml+xml" },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Missing store redirect destination");
      const target = new URL(location, url);
      url = normalizeSavedUrl(target.href);
      if (url !== normalizeSavedUrl(expectedUrl)) throw new Error("Store redirected away from saved product");
      // A validated redirect may require a trailing slash for the HTTP
      // request, even though both spellings identify the same saved product.
      if (target.pathname.endsWith('/')) {
        const next = new URL(url);
        if (!next.pathname.endsWith('/')) next.pathname += '/';
        url = next.href;
      }
      continue;
    }
    if (!response.ok || (response.url && normalizeSavedUrl(response.url) !== normalizeSavedUrl(expectedUrl))) {
      throw new Error("Store did not return the saved product page");
    }
    const type = response.headers.get("content-type") ?? "";
    if (type && !(json ? /application\/(?:[\w.+-]*\+)?json/i : /text\/html|application\/xhtml\+xml/i).test(type)) {
      throw new Error("Unexpected store response format");
    }
    if (Number(response.headers.get("content-length")) > maxPageBytes || !response.body) throw new Error("Store response too large or empty");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxPageBytes) throw new Error("Store response too large");
        text += decoder.decode(value, { stream: true });
      }
      return text + decoder.decode();
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  throw new Error("Too many store redirects");
}

function matchesItem(item: SavedProduct, product: SavedProduct | null): product is SavedProduct {
  if (!product || (!product.savedPrice && product.availability !== 'out_of_stock')) return false;
  if (product.savedPrice && (!Number.isSafeInteger(product.savedPrice.amountMinor) || product.savedPrice.amountMinor <= 0)) return false;
  if (item.savedPrice && product.savedPrice && product.savedPrice.currency !== item.savedPrice.currency) return false;
  if (product.retailerId !== item.retailerId) return false;
  return matchesSavedIdentity(item, product);
}

/** Only read an already loaded, matching user tab; never alter its location. */
export async function readExistingProductTab(
  url: string,
  item: SavedProduct,
  options: { allowWwwAlias?: boolean } = {},
): Promise<SavedProduct | null> {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    const tabUrl = options.allowWwwAlias ? alignWwwHost(tab.url, url) : tab.url;
    if (typeof tab.id !== "number" || tab.status !== "complete" || !sameUrl(tabUrl, url)) continue;
    try {
      const results = await withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["savedMonitoringCapture.js"] }));
      const captured = results.find((result) => result.frameId === 0)?.result as SavedProduct | null | undefined;
      let product = captured && options.allowWwwAlias
        ? { ...captured, canonicalUrl: alignWwwHost(captured.canonicalUrl, url) ?? captured.canonicalUrl }
        : captured;
      const currentTab = await chrome.tabs.get(tab.id);
      if (currentTab.url !== tab.url) continue;
      // Only the live tab has independently proven the selected URL. A
      // colour-neutral canonical there is safe if no other selector is lost.
      if (product) {
        const canonical = new URL(normalizeSavedUrl(product.canonicalUrl));
        const loaded = new URL(normalizeSavedUrl(url));
        if (canonical.origin === loaded.origin && canonical.pathname === loaded.pathname &&
            !canonical.search && loaded.search && [...loaded.searchParams.keys()].every(key => /^colou?r$/i.test(key))) {
          product = { ...product, canonicalUrl: loaded.href };
        }
      }
      if (matchesItem(item, product ?? null)) return product ?? null;
    } catch {
      // Closed or navigated user tabs are left untouched.
    }
  }
  return null;
}

function alignWwwHost(candidate: string | undefined, expected: string): string | undefined {
  if (!candidate) return candidate;
  try {
    const actual = new URL(candidate);
    const target = new URL(expected);
    if (actual.hostname.replace(/^www\./, "") === target.hostname.replace(/^www\./, "")) {
      actual.hostname = target.hostname;
    }
    return actual.href;
  } catch { return candidate; }
}

function sameUrl(candidate: string | undefined, expected: string): boolean {
  if (!candidate) return false;
  try {
    const normalized = normalizeSavedUrl(candidate);
    if (normalized === expected) return true;
    const actual = new URL(normalized);
    const saved = new URL(expected);
    const productId = frasersProductId(saved);
    return Boolean(productId && actual.origin === saved.origin && actual.search === saved.search && frasersProductId(actual) === productId);
  } catch { return false; }
}

async function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Existing tab read timed out")), 5_000);
    })]);
  } finally { clearTimeout(timer); }
}
