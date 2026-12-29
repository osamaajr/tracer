import { parseGbpPrice } from "../domain/money";
import { asRecord, firstString, jsonLdHasType } from "./jsonLd";
import { normalizeRetailerUrl } from "./urlSafety";

// John Lewis shares one /p number across colours. The full path identifies
// the chosen variant, while its offer carries the SKU and price.
export function johnLewisVariant(nodes: unknown[], pageUrl: string): Record<string, unknown> | null | undefined {
  const groups = nodes.filter(node => jsonLdHasType(node, "ProductGroup") ||
    jsonLdHasType(node, "https://schema.org/ProductGroup"));
  if (!groups.length) return undefined;
  const page = normalizeRetailerUrl("john-lewis", pageUrl);
  if (!page.productId) return undefined;
  const resolve = (input: unknown) => {
    if (typeof input !== "string" || !input.trim()) return null;
    try {
      return normalizeRetailerUrl("john-lewis", new URL(input, page.url).href, { requireProductUrl: true });
    } catch {
      return null;
    }
  };
  const relevant = groups.map(asRecord).filter(group => group && resolve(group.url)?.productId === page.productId);
  if (!relevant.length) return undefined;
  const group = relevant[0];
  // Null indicates conflicting evidence. Do not fall back to a recommended
  // product or the first price in a group.
  if (relevant.length !== 1 || !group || !Array.isArray(group.hasVariant)) return null;
  const variants = group.hasVariant.map(asRecord).filter(variant => variant && resolve(variant.url)?.url === page.url);
  const variant = variants[0];
  if (variants.length !== 1 || !variant) return null;
  const offers = (Array.isArray(variant.offers) ? variant.offers : [variant.offers])
    .map(asRecord).filter(offer => offer && (offer.url === undefined || resolve(offer.url)?.url === page.url));
  const offer = offers[0];
  if (offers.length !== 1 || !offer || offer.priceCurrency !== "GBP") return null;
  // Missing structured prices must not fall through to a delivery charge or
  // another colour's price in the surrounding page.
  const price = typeof offer.price === "string" || typeof offer.price === "number"
    ? parseGbpPrice(offer.price) : null;
  if (!price || price.amountMinor <= 0 || price.currency !== "GBP") return null;
  const sku = firstString(offer.sku) ?? firstString(variant.sku);
  if (variant.sku && sku !== variant.sku) return null;
  return { ...variant, productID: page.productId, url: page.url, offers: offer, sku };
}
