import { extractSavedProduct, extractZaraSavedProduct, findProductPageImages, isProductDetailPath, productImageIdentity, type SavedProduct } from '@tracer/core';
const traceEnabled = import.meta.env.MODE !== 'production' || import.meta.env.VITE_TRACER_STARTUP_TRACE === true;
type WatchlistCaptureListener = (
  message: { type?: string },
  sender: chrome.runtime.MessageSender,
  respond: (response?: unknown) => void,
) => boolean;

declare global {
  interface Window {
    __tracerWatchlistCaptureListener?: WatchlistCaptureListener;
    __tracerCancelHydration?: () => void;
  }
}

window.__tracerCancelHydration?.();
const previousListener = window.__tracerWatchlistCaptureListener;
if (previousListener) chrome.runtime.onMessage.removeListener(previousListener);

const watchlistCaptureListener: WatchlistCaptureListener = (message, _sender, respond) => {
  if (message.type !== 'TRACER_EXTRACT_SAVED_PRODUCT') return false;
  const extractionStartedAt = performance.now();
  const pageUrl = location.href;
  void extractCurrentSavedProduct(pageUrl).then((capturedProduct) => {
    const product = location.href === pageUrl ? capturedProduct : null;
    const extractionEndedAt = performance.now();
    if (traceEnabled) console.debug(`[Tracer startup] product metadata extraction: ${(extractionEndedAt - extractionStartedAt).toFixed(1)}ms`);
    respond({product, pageUrl, imageCandidates: product?.imageUrl ? [product.imageUrl] : [], imageCandidatesPending: Boolean(product)});
    if (!product) return;

    // Return the product before scanning and ranking every gallery image. The
    // popup can show the item immediately, then receive the richer image list.
    window.setTimeout(() => {
      if (location.href !== pageUrl) return;
      const imageStartedAt = performance.now();
      let rankedImages: ReturnType<typeof findProductPageImages> = [];
      try {
        rankedImages = findProductPageImages(document, pageUrl, {
          productName: product.name,
          productIdentifiers: [product.externalProductId, product.sku],
          ...(new URL(pageUrl).hostname === 'www.amazon.com.br' || new URL(pageUrl).hostname === 'amazon.com.br'
            ? { retailerSelectors: ['#dp-container #landingImage'] } : {}),
        });
      } catch {
        // The metadata result remains usable if optional gallery ranking fails.
      }
      if (traceEnabled) console.debug(`[Tracer startup] image candidate extraction + ranking: ${(performance.now() - imageStartedAt).toFixed(1)}ms`);
      const imageCandidates: string[] = [];
      const seenImages = new Set<string>();
      for (const url of [product.imageUrl, ...rankedImages.map((candidate) => candidate.url)]) {
        if (!url) continue;
        const identity = productImageIdentity(url);
        if (seenImages.has(identity)) continue;
        seenImages.add(identity);
        imageCandidates.push(url);
      }
      try {
        chrome.runtime.sendMessage({
          type: 'TRACER_PRODUCT_IMAGES_READY',
          pageUrl,
          imageCandidates,
          imageExtractionMs: performance.now() - imageStartedAt,
        }, () => void chrome.runtime.lastError);
      } catch {
        // The popup may have closed while the optional image pass was running.
      }
    }, 0);
  });
  return true;
};

window.__tracerWatchlistCaptureListener = watchlistCaptureListener;
chrome.runtime.onMessage.addListener(watchlistCaptureListener);

async function extractCurrentSavedProduct(pageUrl: string) {
  const standardStartedAt = performance.now();
  window.__tracerCancelHydration?.();
  const read = () => extractSavedProduct(document, pageUrl, {
    includeImage: false, includePrimaryImage: true,
    ...(traceEnabled ? {
      onTiming: (name: string, durationMs: number) => console.debug(`[Tracer startup] ${name}: ${durationMs.toFixed(1)}ms`),
    } : {}),
  });
  const standard = read();
  if (traceEnabled) console.debug(`[Tracer startup] extractSavedProduct metadata: ${(performance.now() - standardStartedAt).toFixed(1)}ms`);
  if (standard?.savedPrice || standard?.availability === 'out_of_stock') return standard;
  const url = new URL(pageUrl);
  if (!/(^|\.)zara\.com$/i.test(url.hostname)) {
    if (typeof MutationObserver === 'undefined' || (!standard && !isProductDetailPath(url.pathname))) return standard;
    return awaitHydration(pageUrl, standard, read);
  }
  try {
    const ajaxUrl = new URL(pageUrl);
    ajaxUrl.searchParams.set('ajax', 'true');
    const response = await fetch(ajaxUrl, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return standard;
    return extractZaraSavedProduct(await response.json(), pageUrl) ?? standard;
  } catch {
    return standard;
  }
}

// Only observe an incomplete product during a popup request. Bound both elapsed
// time and DOM reads, even on busy SPAs that continually update the page.
function awaitHydration(pageUrl: string, initial: SavedProduct | null, read: () => SavedProduct | null) {
  return new Promise<SavedProduct | null>(resolve => {
    let latest = initial;
    let reads = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: SavedProduct | null) => {
      observer.disconnect();
      clearTimeout(deadline);
      clearTimeout(pending);
      delete window.__tracerCancelHydration;
      resolve(location.href === pageUrl ? result : null);
    };
    const check = () => {
      pending = undefined;
      if (location.href !== pageUrl) return finish(null);
      latest = read();
      if (++reads >= 3 || latest?.savedPrice || latest?.availability === 'out_of_stock') finish(latest);
    };
    const observer = new MutationObserver(() => {
      if (location.href !== pageUrl) return finish(null);
      if (pending === undefined) pending = setTimeout(check, 65);
    });
    const deadline = setTimeout(() => finish(pending === undefined ? latest : read()), 550);
    window.__tracerCancelHydration = () => finish(null);
    observer.observe(document, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['content', 'href', 'data-price', 'data-product-price', 'aria-label'],
    });
  });
}
