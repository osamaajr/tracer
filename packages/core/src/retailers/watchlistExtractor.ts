import { articleDetail, specificationDetail } from './articleDetail';
import { productIdentity } from './productIdentity';
import { johnLewisVariant } from './johnLewisVariant';
import type { Money } from "../domain/types";
import type { SavedProduct } from "../domain/watchlist";
import type { PurchaseDraft, PurchaseLineItemDraft } from '../domain/types';
import { parsePrice } from '../domain/money';
import { asRecord, extractJsonLdObjects, flattenJsonLd, jsonLdHasType, firstString } from './jsonLd';
import { findProductPageImage, selectProductImage } from './productImage';
import { stockFromOffers, stockFromProductDom, stockFromValue } from './productAvailability';
import { receiptPriceText } from './receiptText';
import { extractAmazonBrSavedProduct, isAmazonBrHost } from './amazonBrProductExtractor';
import { extractFrasersSavedProduct, frasersProductId } from './frasersSavedProduct';
import {
  createGenericRetailerIdFromHost,
  deriveRetailerNameFromHost,
  normalizePublicStoreUrl,
  normalizeRetailerUrl,
} from './urlSafety';

export function normalizeSavedUrl(raw: string): string {
  const safe = normalizePublicStoreUrl(raw);
  if (/(^|\.)johnlewis\.com$/.test(safe.host)) return normalizeRetailerUrl('john-lewis', raw).url;
  return safe.url;
}

export function sameSavedUrl(left: string, right: string): boolean {
  try { return normalizeSavedUrl(left) === normalizeSavedUrl(right); }
  catch { return false; }
}

/** Product evidence is required; a title or an unrelated price alone is never enough. */
export function extractSavedProduct(
  document: Document,
  pageUrl: string,
  options: { includeImage?: boolean; includePrimaryImage?: boolean; savedSku?: string | undefined; onTiming?: (name: string, durationMs: number) => void } = {},
): SavedProduct | null {
  try {
    const measure = <T>(name: string, operation: () => T): T => {
      if (!options.onTiming) return operation();
      const startedAt = performance.now();
      const value = operation();
      options.onTiming?.(name, performance.now() - startedAt);
      return value;
    };
    const page = measure('input URL normalization', () => normalizePublicStoreUrl(pageUrl));
    const requestedUrl = new URL(page.url);
    const requestedPath = requestedUrl.pathname;
    if (/\/(?:cart|basket|checkout|account|orders?)(?:\/|$)/i.test(requestedPath)) return null;
    const isListingRoute = /\/(?:search(?:[-_]results)?|collections?|categor(?:y|ies)|catalog(?:ue)?)(?:\/|$)/i.test(requestedPath);
    const hasNestedProductRoute = /\/products?\//i.test(requestedPath);
    const catalog = /\/catalog(?:ue)?\//i.test(requestedPath) && !/\/(?:categories|category|collections?|search)\//i.test(requestedPath);
    const detailTable = catalog && !hasNestedProductRoute ? specificationDetail(document) : null;
    if (isListingRoute && !hasNestedProductRoute && !detailTable) return null;
    if (!isProductDetailPath(requestedPath) && [...requestedUrl.searchParams.keys()].some(key => /^(?:q|search|query|searchTerm)$/i.test(key))) return null;
    // Preserve generic structured-data capture for other Amazon layouts. Once
    // the current Brasil product DOM is present, its identity guards own the result.
    if (isAmazonBrHost(page.host) && document.querySelector('#dp-container #productTitle')) {
      return measure('Amazon Brasil product capture', () => extractAmazonBrSavedProduct(document, page.url, options));
    }
    if (frasersProductId(requestedUrl) && document.querySelector('[data-testid="buy-zone"]')) {
      const product = measure('Flannels and Sports Direct product capture', () => extractFrasersSavedProduct(document, pageUrl, options));
      if (product !== undefined) return product;
    }
    const metaValues = measure('meta and OpenGraph collection', () => {
      const values = new Map<string, string>();
      for (const element of Array.from(document.querySelectorAll<HTMLMetaElement>('meta[property], meta[name]'))) {
        const value = element.getAttribute('content')?.trim();
        if (!value) continue;
        for (const attribute of ['property', 'name']) {
          const key = element.getAttribute(attribute);
          if (key && !values.has(key)) values.set(key, value);
        }
      }
      return values;
    });
    const meta = (key: string) => metaValues.get(key);
    let url = measure('canonical URL normalization', () => {
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
      return normalizePublicStoreUrl(new URL(canonical || page.url, pageUrl).href, { expectedHost: page.host }).url;
    });
    if (new URL(url).pathname === '/') return null;
    // SPA metadata can lag behind navigation. A canonical from another page
    // cannot establish the identity of the page currently being scanned.
    const canonicalPath = new URL(url).pathname.replace(/\/$/, '');
    const currentPath = requestedPath.replace(/\/$/, '');
    const objects = measure('JSON-LD parse + traversal', () => flattenJsonLd(extractJsonLdObjects(document)));
    const johnLewis = /^(www\.)?johnlewis\.com$/.test(page.host) ? johnLewisVariant(objects, page.url) : undefined;
    if (johnLewis === null) return null;
    const entities = johnLewis ? [johnLewis] : objects.flatMap(value => {
      const entity = asRecord(value)?.mainEntity;
      return [value, ...(Array.isArray(entity) ? entity : entity ? [entity] : [])];
    });
    const products = entities.filter(p => jsonLdHasType(p, 'Product') || jsonLdHasType(p, 'https://schema.org/Product')).map(asRecord).filter(p => p !== null);
    const groups = entities.filter(p => jsonLdHasType(p, 'ProductGroup') || jsonLdHasType(p, 'https://schema.org/ProductGroup')).map(asRecord).filter(p => p !== null);
    const identity = productIdentity(requestedUrl, new URL(url), pageUrl);
    if (identity.conflictingCanonical) return null;
    const matchesVariantPage = (raw: unknown) => identity.exact(raw, true);
    const matchingVariants = groups.flatMap(group => {
      const groupUrls = [group.url, group['@id']].filter(Boolean);
      if (groupUrls.length && !groupUrls.some(identity.matches)) return [];
      return asRecords(group.hasVariant).filter(variant =>
        (matchesVariantPage(variant.url) || asRecords(variant.offers).some(offer => matchesVariantPage(offer.url))) &&
        (!variant.url || matchesVariantPage(variant.url) || identity.matches(variant.url)),
      ).map(variant => ({ group, variant }));
    });
    if (matchingVariants.length > 1) return null;
    const selectedVariant = matchingVariants[0];
    const canonicalMatchesPage = canonicalPath === currentPath || hasNestedProductRoute && currentPath.endsWith(canonicalPath);
    if (!canonicalMatchesPage && !selectedVariant) return null;
    if (!canonicalMatchesPage && selectedVariant?.group.sku &&
      selectedVariant.group.sku !== selectedVariant.variant.sku) return null;
    if (selectedVariant) url = page.url;
    const matchesPage = (raw: unknown) => identity.matches(raw) || Boolean(selectedVariant && matchesVariantPage(raw));
    const active = (raw: unknown) => identity.exact(raw, Boolean(selectedVariant));
    const candidates = products.filter(p => !p.url || matchesPage(p.url));
    const exactProducts = candidates.filter(p => active(p.url) || asRecords(p.offers).some(o => active(o.url)));
    const matchingProducts = exactProducts.length ? exactProducts : candidates.filter(p =>
      matchesPage(p.url) || asRecords(p.offers).some(offer => matchesPage(offer.url)));
    if (!selectedVariant && matchingProducts.length > 1) return null;
    let product: Record<string, unknown> | undefined = selectedVariant
      ? { ...selectedVariant.group, ...selectedVariant.variant, url: page.url, hasVariant: [] }
      : products.length === 1 ? products[0] : matchingProducts[0];
    if (!product && groups.length === 1) product = groups[0];
    if ((products.length > 1 || groups.length > 1) && !product) return null;
    if (product?.url && !matchesPage(product.url)) return null;
    const offerUrls = asRecords(product?.offers).map(offer => offer.url).filter(raw => typeof raw === 'string');
    // A storefront can link every offer to a child of the base product
    // (including its sole default variant). This never overrides a selection.
    if (offerUrls.length && !offerUrls.some(matchesPage) &&
      !(matchesPage(product?.url) && offerUrls.every(identity.isChildOffer))) return null;
    if (requestedUrl.search && active(product?.url)) url = page.url;
    const scopes = measure('itemprop product scope scan', () => document.querySelectorAll('[itemtype$="/Product"]'));
    let scope = scopes.length === 1 ? scopes[0] : null;
    if (scopes.length > 1 && !product) return null;
    const ogProduct = /^(?:product|product\.item)$/i.test(meta('og:type') || '');
    const productRoute = isProductDetailPath(canonicalPath);
    if (product && !product.url && !offerUrls.length && typeof product['@id'] === 'string') {
      const target = new URL(product['@id'], pageUrl);
      if (isProductDetailPath(target.pathname) && !matchesPage(target.href)) return null;
    }
    const { productForm, addControl, headings } = measure('product DOM evidence scan', () => {
      const belongsToAnotherCard = (element: Element) => {
        const card = element.closest('li, article, [class*="product-card" i], [class*="product-tile" i], [class*="product-item" i], [data-testid*="product-card" i]');
        return Boolean(card && !card.querySelector('h1') && Array.from(card.querySelectorAll('a[href]')).some(link => !matchesPage(link.getAttribute('href'))));
      };
      const form = Array.from(document.querySelectorAll('main form[action*="/cart/add"], form[action="/cart/add"]'))
        .find(element => !belongsToAnotherCard(element));
      let hasAddControl = false;
      for (const element of (document.querySelector('main') ?? document).querySelectorAll('button, [role="button"]')) {
        if (/^add\s+to\s+(?:bag|basket|cart|trolley)$/i.test(element.textContent?.trim() ?? '')) {
          // Quick-add controls in recommendation/listing cards are not the
          // purchase control for the page's main product.
          if (belongsToAnotherCard(element)) continue;
          hasAddControl = true;
          break;
        }
      }
      return { productForm: form, addControl: hasAddControl, headings: document.querySelectorAll('h1') };
    });
    const hasSingleProductName = headings.length === 1 || Boolean(meta('og:title'));
    const detailControl = Boolean(productForm) || addControl;
    const domProduct = productRoute && hasSingleProductName && detailControl;
    const hasPageType = (type: string) => objects.some(value =>
      jsonLdHasType(value, type) || jsonLdHasType(value, `https://schema.org/${type}`),
    );
    // Some stores publish Product + AggregateOffer for an entire category.
    // Explicit listing evidence wins over even a matching Product URL.
    if (hasPageType('CollectionPage') || hasPageType('SearchResultsPage')) return null;
    if (objects.some(value => asRecords(asRecord(value)?.mainEntity).some(entity =>
      jsonLdHasType(entity, 'ItemList') || jsonLdHasType(entity, 'https://schema.org/ItemList'),
    ))) return null;
    if (hasProductListingControls(document, page.url) && !(productRoute && detailControl)) return null;
    if (!productRoute && !detailControl && hasPageType('ItemList')) return null;
    const aggregateOffers = asRecords(product?.offers).filter(offer =>
      jsonLdHasType(offer, 'AggregateOffer') || jsonLdHasType(offer, 'https://schema.org/AggregateOffer'),
    );
    if (aggregateOffers.length && !productRoute && !detailControl) return null;
    // OpenGraph alone describes categories too. Require a detail route or a
    // real purchase control before allowing it to establish product identity.
    const ogDetail = ogProduct && (productRoute || headings.length === 1 && detailControl);
    let scopeDetail = Boolean(scope && (productRoute || detailControl || headings.length === 1 && scope.contains(headings[0]!)));
    if (scopeDetail && scope) {
      const scopeUrl = scope.querySelector('[itemprop="url"]');
      const rawScopeUrl = scopeUrl?.getAttribute('href') ?? scopeUrl?.getAttribute('content');
      if (rawScopeUrl && !matchesPage(rawScopeUrl)) scopeDetail = false;
    }
    if (!scopeDetail) scope = null;
    const article = !product && !scopeDetail && !hasPageType('ItemList')
      ? detailTable || (productRoute ? articleDetail(document, canonicalPath, meta('og:title')) : null) : null;
    if (!product && !scopeDetail && !ogDetail && !domProduct && !article) return null;
    if (product && !productRoute && !detailControl && !matchesPage(product.url)) return null;
    const name = (firstString(product?.name) || scope?.querySelector('[itemprop="name"]')?.textContent || article?.name || meta('og:title') || headings[0]?.textContent)?.trim().replace(/\s+/g, ' ');
    if (!name || name.length < 2 || name.length > 300) return null;
    const retailerId = /(^|\.)johnlewis\.com$/.test(page.host) ? 'john-lewis' : createGenericRetailerIdFromHost(page.host);
    const retailer = retailerId === 'john-lewis'
      ? 'John Lewis'
      : meta('og:site_name') || deriveRetailerNameFromHost(page.host);
    const result: SavedProduct = { name, retailer, retailerId, canonicalUrl: normalizeSavedUrl(url) };
    const variants = Array.isArray(product?.hasVariant)
      ? product.hasVariant.map(asRecord).filter((variant) => variant !== null)
      : [];
    const productSku = identifier(product?.sku) || article?.id || null;
    const offers = [
      ...asRecords(product?.offers),
      ...variants.flatMap((variant) => asRecords(variant.offers)),
    ];
    const skuOffers = productSku ? offers.filter(candidate => identifier(candidate.sku) === productSku) : [];
    const variantOffers = offers.filter(candidate => active(candidate.url));
    if (requestedUrl.search && variants.length && !selectedVariant &&
      variants.some(v => v.url || asRecords(v.offers).some(o => o.url)) && !variantOffers.length) return null;
    const stockOffers = variantOffers.length ? variantOffers : skuOffers.length ? skuOffers : offers;
    if (requestedUrl.search && !variantOffers.length && offerUrls.some(raw => !matchesPage(raw))) return null;
    const structuredStock = stockFromOffers(stockOffers);
    // A sold-out size's cheaper offer is not a purchasable price drop for an
    // unselected product that still has other sizes available.
    const availableOffers = stockOffers.filter(candidate => stockFromValue(candidate.availability) === 'in_stock');
    const uncertainOffers = stockOffers.filter(candidate => stockFromValue(candidate.availability) === 'unknown');
    const offer = selectOffer(availableOffers.length ? availableOffers : uncertainOffers.length ? uncertainOffers : stockOffers, productSku, url, page.url);
    if (variantOffers.length && requestedUrl.search) result.canonicalUrl = normalizeSavedUrl(page.url);
    const structuredColour = firstString(offer?.color) || firstString(product?.color) || firstString(product?.colour) || article?.colour;
    if (identity.colour) {
      const label = Array.from(document.querySelectorAll('main span, main dt, main label')).find(node =>
        /^colou?r\s*:?$/i.test(node.textContent?.trim() ?? '') &&
        identity.matchesColour(node.nextElementSibling?.textContent?.trim() ?? ''));
      const selected = label?.nextElementSibling?.textContent?.trim();
      if (structuredColour && !identity.matchesColour(structuredColour) && !selected &&
        !variantOffers.length && !selectedVariant && !active(product?.url)) return null;
      if (selected || structuredColour && identity.matchesColour(structuredColour)) result.canonicalUrl = normalizeSavedUrl(page.url);
      if (result.canonicalUrl === normalizeSavedUrl(page.url)) {
        result.colour = selected || (structuredColour && identity.matchesColour(structuredColour) ? structuredColour : identity.colour);
      }
    } else if (structuredColour) result.colour = structuredColour;
    // Do not let DOM copy for another size override conflicting offer evidence.
    result.availability = structuredStock !== 'unknown' ? structuredStock
      : stockOffers.some(candidate => candidate.availability !== undefined) ? 'unknown'
      : stockFromProductDom(document, scope ?? null);
    const priceNode = scope?.querySelector('[itemprop="price"]');
    const metaPrice = meta('product:price:amount') ?? meta('og:price:amount');
    const metaCurrency = meta('product:price:currency') ?? meta('og:price:currency');
    const priceSpecification = currentPriceSpecification(offer);
    const isPriceRange = offer?.lowPrice !== undefined && offer?.highPrice !== undefined && String(offer.lowPrice) !== String(offer.highPrice);
    // A generic price label cannot disambiguate competing offers or a range.
    const ambiguousPrice = isPriceRange || (!offer && stockOffers.length > 1);
    const rawPrice = ambiguousPrice ? undefined : offer?.price ?? priceSpecification?.price ?? offer?.lowPrice ??
      priceNode?.getAttribute('content') ?? priceNode?.textContent ?? ((ogProduct || domProduct) ? metaPrice : undefined);
    const currency = (firstString(offer?.priceCurrency) || firstString(priceSpecification?.priceCurrency) || scope?.querySelector('[itemprop="priceCurrency"]')?.getAttribute('content') || metaCurrency)?.trim().toUpperCase();
    // Do not guess currency or use range, recommended-product, or arbitrary DOM prices.
    if (currency && /^[A-Z]{3}$/.test(currency) && (typeof rawPrice === 'string' || typeof rawPrice === 'number')) {
      const price = parsePrice(typeof rawPrice === 'string' || typeof rawPrice === 'number' ? rawPrice : undefined, currency);
      if (price && price.currency === currency && price.amountMinor > 0) result.savedPrice = price;
    }
    if (!result.savedPrice && !ambiguousPrice && (product || scopeDetail || ogDetail || domProduct || article)) {
      const domPrice = findScopedDomPrice(document, currency ?? inferPageCurrency(page.url));
      if (domPrice && (!currency || currency === domPrice.currency)) result.savedPrice = domPrice;
    }
    const structuredImage = offer?.image ?? product?.image ?? article?.image ?? variants[0]?.image;
    if (options.includeImage !== false) {
      const image = findProductPageImage(document, page.url, {
        structuredImage,
        productName: name,
        retailerSelectors: retailerId === 'john-lewis'
          ? ["[data-test*='product-image' i] img", "[data-testid*='product-image' i] img"]
          : undefined,
      });
      if (image) result.imageUrl = image.url;
    } else if (options.includePrimaryImage && structuredImage && (article || selectedVariant || variantOffers.length && requestedUrl.search)) {
      // The popup returns metadata before its gallery pass. Keep the selected
      // variant ahead of parent OpenGraph images without another DOM scan.
      const image = selectProductImage([{ value: structuredImage, source: 'json_ld' }], pageUrl, name);
      if (image) result.imageUrl = image.url;
    }
    const sku = identifier(offer?.sku) || productSku || (variants.length === 1 ? firstString(variants[0]?.sku) : null);
    const productId = identifier(product?.productID) || identifier(product?.productGroupID) || normalizeRetailerUrl(retailerId, url).productId;
    if (sku) result.sku = sku;
    if (productId) result.externalProductId = productId;
    return result;
  } catch { return null; }
}

export function isProductDetailPath(path: string): boolean {
  return /\/(?:products?|prd|dp|p)\//i.test(path) || /\/productpage\.\d+/i.test(path) ||
    /\/p\d+(?:\/|$)/i.test(path) || /-p\d+\.html$/i.test(path);
}

function hasProductListingControls(document: Document, pageUrl: string): boolean {
  const main = document.querySelector('main') ?? document.body;
  if (!main) return false;
  const sortControl = Array.from(main.querySelectorAll('select, [role="combobox"], button[aria-label]')).some(element => {
    // A product's review/Q&A sorting is not a product-list filter. Sold-out
    // details can legitimately have these controls without an add button.
    if (/^sort\s+(?:reviews?|questions?|answers?)$/i.test(element.getAttribute('aria-label')?.trim() ?? '')) return false;
    return /sort(?:\s|[-_]|$)|most relevant/i.test([
      element.getAttribute('aria-label'), element.getAttribute('name'), element.id,
      element.tagName === 'SELECT' ? element.textContent : '',
    ].join(' '));
  });
  if (!sortControl) return false;
  return Array.from(main.querySelectorAll('a[href]')).some(link => {
    try {
      const target = new URL(link.getAttribute('href')!, pageUrl);
      return target.origin === new URL(pageUrl).origin && isProductDetailPath(target.pathname) && normalizeSavedUrl(target.href) !== normalizeSavedUrl(pageUrl);
    } catch { return false; }
  });
}

/**
 * Zara's product application exposes its current product data through the
 * same-origin `?ajax=true` response rather than dependable price markup. Keep
 * this adapter deliberately narrow so arbitrary application numbers can never
 * be mistaken for a product price.
 */
export function extractZaraSavedProduct(payload: unknown, pageUrl: string): SavedProduct | null {
  try {
    const page = normalizePublicStoreUrl(pageUrl);
    if (!/(^|\.)zara\.com$/.test(page.host)) return null;
    const root = asRecord(payload);
    const product = asRecord(root?.product);
    const detail = asRecord(product?.detail);
    const name = firstString(product?.name)?.trim().replace(/\s+/g, ' ');
    if (!root || !product || !detail || !name || name.length > 300) return null;

    const colors = asRecords(detail.colors);
    const prices = colors.map((color) => {
      const price = asRecord(asRecord(color.pricing)?.price);
      const currency = asRecord(price?.currency);
      const amountMinor = price?.value;
      const currencyCode = firstString(currency?.code);
      if (typeof amountMinor !== 'number' || !Number.isInteger(amountMinor) || amountMinor <= 0) return null;
      if (!currencyCode || !/^[A-Z]{3}$/.test(currencyCode)) return null;
      return { amountMinor, currency: currencyCode } satisfies Money;
    }).filter((price): price is Money => price !== null);
    if (!prices.length) return null;
    const signatures = new Set(prices.map((price) => `${price.currency}:${price.amountMinor}`));
    if (signatures.size !== 1) return null;

    const result: SavedProduct = {
      name,
      retailer: 'Zara',
      retailerId: createGenericRetailerIdFromHost(page.host),
      canonicalUrl: normalizeSavedUrl(page.url),
      savedPrice: prices[0]!,
    };
    const reference = firstString(detail.reference) || firstString(detail.displayReference);
    if (reference) result.externalProductId = reference;
    return result;
  } catch {
    return null;
  }
}

function identifier(value: unknown): string | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : firstString(value);
}

function asRecords(value: unknown): Record<string, unknown>[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values.map(asRecord).filter((record) => record !== null);
}

function selectOffer(
  offers: Record<string, unknown>[],
  productSku: string | null,
  canonicalUrl: string,
  pageUrl: string,
): Record<string, unknown> | null {
  if (!offers.length) return null;
  if (productSku) {
    const skuMatches = offers.filter((offer) => identifier(offer.sku) === productSku);
    if (skuMatches.length === 1) return skuMatches[0]!;
    if (skuMatches.length) offers = skuMatches;
  }
  const urlMatches = offers.filter((offer) => {
    const offerUrl = firstString(offer.url);
    if (!offerUrl) return false;
    try { return normalizeSavedUrl(new URL(offerUrl, pageUrl).href) === normalizeSavedUrl(canonicalUrl); } catch { return false; }
  });
  if (urlMatches.length === 1) return urlMatches[0]!;
  if (urlMatches.length) offers = urlMatches;

  const signatures = offers.map(offerSignature).filter((signature): signature is string => Boolean(signature));
  if (signatures.length === offers.length && new Set(signatures).size === 1) return offers[0] ?? null;
  if (offers.length === 1) return offers[0] ?? null;
  return null;
}

function offerSignature(offer: Record<string, unknown>): string | null {
  const specification = currentPriceSpecification(offer);
  const currency = firstString(offer.priceCurrency) || firstString(specification?.priceCurrency);
  const rawPrice = offer.price ?? specification?.price ?? offer.lowPrice;
  if (!currency || !/^[A-Z]{3}$/.test(currency) || (typeof rawPrice !== 'string' && typeof rawPrice !== 'number')) return null;
  const price = parsePrice(rawPrice, currency);
  return price ? `${price.currency}:${price.amountMinor}` : null;
}

function currentPriceSpecification(offer: Record<string, unknown> | null): Record<string, unknown> | null {
  const specifications = asRecords(offer?.priceSpecification).filter(specification =>
    (!specification['@type'] || jsonLdHasType(specification, 'PriceSpecification') || jsonLdHasType(specification, 'UnitPriceSpecification') || jsonLdHasType(specification, 'https://schema.org/UnitPriceSpecification')) &&
    (!specification.priceType || specification.priceType === 'https://schema.org/SalePrice'),
  );
  return specifications.length === 1 ? specifications[0]! : null;
}

function inferPageCurrency(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    if (url.hostname.endsWith('.co.uk') || /\/(?:uk|en-gb)(?:\/|$)/i.test(url.pathname)) return 'GBP';
    return null;
  } catch { return null; }
}

function findScopedDomPrice(document: Document, currency: string | null): Money | null {
  const selectors = [
    '[itemprop="price"]',
    '[data-product-price]',
    '[data-price]',
    '[data-testid*="price" i]',
    '[data-qa*="price" i]',
    '[aria-label^="price:" i]', '[aria-label^="current price" i]',
    '[class*="price-current" i]',
    '[class*="current-price" i]',
    '[class*="sale-price" i]',
    '[class*="product-price" i]',
    'article [class^="price_" i]', 'article [class="price" i]',
  ];
  const root = document.querySelector('main, [role="main"]') ?? document.body;
  if (!root) return null;
  let candidate: Money | null = null;
  for (const element of Array.from(root.querySelectorAll(selectors.join(','))).slice(0, 30)) {
    if (element.closest('s, del, strike, [hidden], [aria-hidden="true"], [style*="display:none" i], [style*="display: none" i]')) continue;
    const card = element.closest('li, article, aside, [class*="product-card" i], [class*="product-tile" i], [class*="recommend" i]');
    if (card && !card.contains(document.querySelector('h1'))) continue;
    const marker = [element.className, element.getAttribute('data-testid'), element.getAttribute('data-qa')].join(' ');
    if (/original|previous|old[-_ ]?price|price[-_ ]?old|compare[-_ ]?at|instal+ment|delivery|shipping|monthly|unit[-_ ]?price/i.test(marker)) continue;
    const value = element.getAttribute('content') || element.getAttribute('data-product-price') ||
      element.getAttribute('data-price') || receiptPriceText(element) || element.getAttribute('aria-label');
    if (!value || value.length > 80) continue;
    const declared = element.getAttribute('data-currency')?.toUpperCase() || currency;
    const price = parseDisplayedCurrentPrice(value.trim(), declared);
    if (!price || price.amountMinor <= 0) continue;
    if (candidate && (candidate.currency !== price.currency || candidate.amountMinor !== price.amountMinor)) return null;
    candidate = price;
  }
  return candidate;
}

function parseDisplayedCurrentPrice(value: string, currency: string | null): Money | null {
  if (/\b(?:from|monthly|per month|instal+ments?|delivery|shipping|save|each month)\b|\/\s*(?:mo|month|week)\b/i.test(value)) return null;
  const explicit = value.match(/\b(GBP|EUR|USD)\b/i)?.[1]?.toUpperCase() ??
    (value.includes('£') ? 'GBP' : value.includes('€') ? 'EUR' : undefined);
  const code = explicit ?? currency;
  if (!code || !/^[A-Z]{3}$/.test(code) || (value.includes('$') && code !== 'USD')) return null;
  // Sale components often expose a single accessible string such as
  // "Was £85, now £34.99". Prefer the explicitly current value instead of
  // accidentally recording the crossed-out original price.
  const labelledCurrent = value.match(/(?:now|current(?:\s+price)?|sale(?:\s+price)?)\s*[:-]?\s*((?:£|\$|€|GBP|USD|EUR)\s*[0-9][0-9.,\s]*|[0-9][0-9.,\s]*\s*(?:£|\$|€|GBP|USD|EUR))/i)?.[1];
  const current = labelledCurrent || value;
  if (!labelledCurrent && /\b(?:was|rrp|original)\b/i.test(value)) return null;
  if ((current.match(/£|\$|€|GBP|EUR|USD/gi)?.length ?? 0) > 1 || /\d\s*(?:[-–—]|\bto\b)\s*\d/i.test(current)) return null;
  return parsePrice(current.trim(), code);
}

export function savedMatchesPurchase(saved: SavedProduct, draft: Pick<PurchaseDraft, 'retailerId' | 'storeHost'>, item: PurchaseLineItemDraft): boolean {
  try {
    const sameStore = new URL(saved.canonicalUrl).hostname.replace(/^www\./, '') === draft.storeHost.toLowerCase().replace(/^www\./, '');
    if (!sameStore) return false;
    if (saved.externalProductId && item.externalProductId) return saved.externalProductId === item.externalProductId;
    if (saved.sku && item.sku) return saved.sku === item.sku;
    return !!item.productUrl && normalizeSavedUrl(saved.canonicalUrl) === normalizeSavedUrl(item.productUrl);
  } catch {
    return false;
  }
}

type SavedIdentity = Pick<SavedProduct, 'name' | 'canonicalUrl' | 'sku' | 'externalProductId'>;

/** Both remote monitoring and local checks must prove the same product identity. */
export function matchesSavedIdentity(item: SavedIdentity, product: SavedIdentity): boolean {
  const expected = new URL(normalizeSavedUrl(item.canonicalUrl));
  const actual = new URL(normalizeSavedUrl(product.canonicalUrl));
  if (expected.origin !== actual.origin || expected.search !== actual.search) return false;
  const frasersId = frasersProductId(expected);
  const verifiedFrasersProduct = frasersId && frasersProductId(actual) === frasersId && product.externalProductId === frasersId;
  if (!verifiedFrasersProduct && expected.pathname !== actual.pathname) return false;
  const legacyGroupSku = verifiedFrasersProduct && item.sku === frasersId;
  if (item.sku && product.sku && item.sku !== product.sku && !legacyGroupSku) return false;
  if (item.externalProductId && product.externalProductId && item.externalProductId !== product.externalProductId) return false;
  // A stable article path may gain colour or audience qualifiers. Still
  // require evidence from either the SKU or the original product name.
  const articlePath = /\/productpage\.\d+\.html$/i.test(expected.pathname);
  // These stores publish a stable product number even when the title and slug
  // change. Only skip the name comparison for a verified product and colour.
  if (verifiedFrasersProduct && product.sku && /^\d{8}$/.test(product.sku) && product.sku.startsWith(frasersId)
    && (!item.sku || legacyGroupSku || item.sku === product.sku)) return true;
  const words = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  const wanted = words(item.name);
  const found = words(product.name);
  const overlap = wanted.filter((word) => found.includes(word)).length;
  if (articlePath && (item.sku && item.sku === product.sku || wanted.length >= 2 && overlap === wanted.length)) return true;
  return wanted.length > 0 && found.length > 0 && overlap / wanted.length >= 0.75 && overlap / found.length >= 0.65;
}
