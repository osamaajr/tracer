import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ProductRecord } from "@tracer/core";
import { HttpPriceFetcher } from "../httpPriceFetcher";

const product: ProductRecord = {
  id: "prod_trail_pack",
  retailerId: "store_shop-example-com",
  retailerName: "Shop",
  storeHost: "shop.example.com",
  name: "Trail Pack 24L, Moss Green",
  canonicalUrl: "https://shop.example.com/products/trail-pack-24l-moss-green",
  externalProductId: "acme-pack-24-moss",
  sku: "TP24-MOSS",
  firstSeenAt: "2026-09-01T00:00:00.000Z",
  monitoringStatus: "active",
};

describe("HTTP price fetching", () => {
  it('renders a blocked product remotely and applies the same price extraction', async () => {
    const html = readFileSync(new URL('../../../../packages/core/fixtures/generic-store/product-pack-dropped.html', import.meta.url), 'utf8');
    const calls: string[] = [];
    const fetcher = new HttpPriceFetcher({
      maxAttempts: 1,
      fetchImpl: (async (url: string) => { calls.push(url); return new Response('blocked', { status: 403 }); }) as typeof fetch,
      resolveHost: async () => [{ address: '93.184.216.34' }],
      browserRenderer: async (url, hasProductPrice) => {
        calls.push(url);
        expect(hasProductPrice(html, url)).toBe(true);
        return { html, pageUrl: url };
      },
    });
    await expect(fetcher.fetchCurrentPrice(product)).resolves.toMatchObject({
      price: { amountMinor: 7_200, currency: 'GBP' }, productUrl: product.canonicalUrl,
    });
    expect(calls).toEqual([product.canonicalUrl, product.canonicalUrl]);
  });
  it("keeps the requested ProductGroup colour's price and stock state", async () => {
    const html = readFileSync(new URL("../../../../packages/core/src/__tests__/fixtures/footlocker-product-group.html", import.meta.url), "utf8");
    const fetcher = new HttpPriceFetcher({
      maxAttempts: 1,
      fetchImpl: (async () => new Response(html, { status: 200 })) as typeof fetch,
      resolveHost: async () => [{ address: "93.184.216.34" }],
    });
    await expect(fetcher.fetchCurrentPrice({
      ...product, retailerId: "store_footlocker-co-uk", retailerName: "Foot Locker",
      storeHost: "www.footlocker.co.uk", name: "New Balance 740 - Men Shoes",
      canonicalUrl: "https://www.footlocker.co.uk/en/product/new-balance-740-men-shoes/314216963604.html",
      sku: "314216963604",
    })).resolves.toMatchObject({ price: { amountMinor: 7000, currency: "GBP" }, availability: "in_stock", sku: "314216963604" });
  });

  it("retries a transient retailer failure with bounded backoff", async () => {
    const html = readFileSync(
      new URL("../../../../packages/core/fixtures/generic-store/product-pack-dropped.html", import.meta.url),
      "utf8",
    );
    let attempts = 0;
    const delays: number[] = [];
    const fetcher = new HttpPriceFetcher({
      maxAttempts: 2,
      retryDelayMs: 25,
      fetchImpl: (async () => {
        attempts += 1;
        return attempts === 1
          ? new Response("busy", { status: 503 })
          : new Response(html, { status: 200 });
      }) as typeof fetch,
      resolveHost: async () => [{ address: "93.184.216.34" }],
      sleep: async (milliseconds) => { delays.push(milliseconds); },
    });

    await expect(fetcher.fetchCurrentPrice(product)).resolves.toMatchObject({
      price: { amountMinor: 7_200, currency: "GBP" },
    });
    expect(attempts).toBe(2);
    expect(delays).toEqual([25]);
  });

  it("rejects a redirect to a private destination", async () => {
    const fetcher = new HttpPriceFetcher({
      fetchImpl: (async () => new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1/latest" },
      })) as typeof fetch,
      resolveHost: async () => [{ address: "93.184.216.34" }],
      sleep: async () => undefined,
    });

    await expect(fetcher.fetchCurrentPrice(product)).rejects.toThrow("public");
  });

  it("rejects a product host with no public DNS address before fetching", async () => {
    let requests = 0;
    const fetcher = new HttpPriceFetcher({
      fetchImpl: (async () => { requests += 1; return new Response(''); }) as typeof fetch,
      resolveHost: async () => [],
      browserRenderer: async () => { throw new Error('Browser should not start'); },
    });

    await expect(fetcher.fetchCurrentPrice(product)).rejects.toThrow('no public DNS address');
    expect(requests).toBe(0);
  });

  it("rejects a same-store redirect to a different product before extracting a price", async () => {
    const fetcher = new HttpPriceFetcher({
      maxAttempts: 1,
      fetchImpl: (async () => new Response(null, {
        status: 302,
        headers: { location: 'https://shop.example.com/products/another-pack' },
      })) as typeof fetch,
      resolveHost: async () => [{ address: '93.184.216.34' }],
      browserRenderer: async () => { throw new Error('Browser should not start'); },
    });

    await expect(fetcher.fetchCurrentPrice(product)).rejects.toThrow('different product');
  });

  it("uses the final page URL when a store adds a trailing slash", async () => {
    const pageUrl = `${product.canonicalUrl}/`;
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Product',
      name: product.name, url: pageUrl,
      offers: { '@type': 'Offer', price: '72.00', priceCurrency: 'GBP', availability: 'https://schema.org/InStock' },
    })}</script></head><body><h1>${product.name}</h1></body></html>`;
    const requests: string[] = [];
    const fetcher = new HttpPriceFetcher({
      maxAttempts: 1,
      fetchImpl: (async (url: string) => {
        requests.push(url);
        return url === product.canonicalUrl
          ? new Response(null, { status: 301, headers: { location: pageUrl } })
          : new Response(html);
      }) as typeof fetch,
      resolveHost: async () => [{ address: '93.184.216.34' }],
      browserRenderer: async () => { throw new Error('Browser should not start'); },
    });

    await expect(fetcher.fetchCurrentPrice(product)).resolves.toMatchObject({
      productUrl: product.canonicalUrl, price: { amountMinor: 7200, currency: 'GBP' },
    });
    expect(requests).toEqual([product.canonicalUrl, pageUrl]);
  });

  it("detects a current sale price from scoped product markup without JSON-LD", async () => {
    const html = `
      <!doctype html><html><head>
        <meta property="og:type" content="product" />
        <meta property="og:title" content="Trail Pack 24L, Moss Green" />
        <meta property="og:site_name" content="Shop" />
        <meta property="product:price:currency" content="GBP" />
        <link rel="canonical" href="https://shop.example.com/products/trail-pack-24l-moss-green" />
      </head><body><main>
        <h1>Trail Pack 24L, Moss Green</h1>
        <div class="current-price">Was £84.50, now £69.50</div>
      </main></body></html>
    `;
    const fetcher = new HttpPriceFetcher({
      maxAttempts: 1,
      fetchImpl: (async () => new Response(html, { status: 200 })) as typeof fetch,
      resolveHost: async () => [{ address: "93.184.216.34" }],
    });

    await expect(fetcher.fetchCurrentPrice(product)).resolves.toMatchObject({
      productName: "Trail Pack 24L, Moss Green",
      price: { amountMinor: 6_950, currency: "GBP" },
      availability: "unknown",
    });
  });
});
