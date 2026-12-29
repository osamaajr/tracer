import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { extractSavedProduct, normalizeSavedUrl, sameSavedUrl } from '../retailers/watchlistExtractor';

const base = 'https://store.example/p/coat-10001';
const selected = base + '?color=SLATEGREY';
const offer = {
  url: '/p/coat-10001/?color=SLATEGREY&extid=ps_pla&cq_src=ads&cq_cmp=1&cq_med=pla&cq_con=&cq_term=&cq_plac=&cq_net=x&cq_plt=gp&gclsrc=aw.ds&gad_source=1&gad_campaignid=2&gbraid=3&gclid=4',
  priceSpecification: { '@type': 'UnitPriceSpecification', price: '130', priceCurrency: 'GBP' },
  availability: 'OutOfStock', sku: 'grey',
};
function capture(data: object, url = selected, canonical = base) {
  const { document } = parseHTML(`<html><head><link rel="canonical" href="${canonical}">
    <script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Coat', ...data })}</script>
    </head><body><main><p><span>Colour</span><span> Slate Grey</span></p></main></body></html>`);
  return extractSavedProduct(document, url);
}

describe('active product identity', () => {
  it('matches relative advertised offers even when the canonical omits colour', () => {
    expect(capture({ offers: offer }, selected + '&UTM_Source=feed')).toMatchObject({
      canonicalUrl: selected, colour: 'Slate Grey', sku: 'grey', availability: 'out_of_stock',
      savedPrice: { currency: 'GBP', amountMinor: 13000 },
    });
  });
  it('prioritises selected stock and price over the default SKU and in-stock siblings', () => {
    const other = { url: base + '?color=RED', sku: 'red', price: 2, priceCurrency: 'GBP', availability: 'InStock' };
    expect(capture({ url: base, sku: 'red', offers: [other, offer] })).toMatchObject({
      sku: 'grey', availability: 'out_of_stock', savedPrice: { amountMinor: 13000 },
    });
  });
  it.each(['?color=RED', '?color=SLATEGREY&size=M', '?color=SLATEGREY&extid=456', '?id=9', '/other', 'https://other.example/p/coat-10001'])('rejects conflicting offer %s', suffix => {
    expect(capture({ url: base, offers: { ...offer, url: suffix.startsWith('https') ? suffix : base + suffix } })).toBeNull();
  });
  it('rejects stale canonical selection and ambiguous matches', () => {
    expect(capture({ offers: offer }, selected, base + '?color=blue')).toBeNull();
    expect(capture({ offers: [offer, { ...offer, price: 2, priceCurrency: 'GBP' }] })?.savedPrice).toBeUndefined();
  });
  it('selects an explicitly linked variant without requiring a group URL', () => {
    expect(capture({ '@type': 'ProductGroup', hasVariant: [
      { name: 'Red coat', offers: { ...offer, url: '?color=RED' } },
      { name: 'Grey coat', offers: { ...offer, url: '?colour=Slate+Grey' } },
    ] })).toMatchObject({ name: 'Grey coat', sku: 'grey', canonicalUrl: selected });
  });
  it('accepts a default child offer only for its own unselected parent', () => {
    const child = { ...offer, url: base + '?variant=234' };
    expect(capture({ url: base, offers: child }, base)?.savedPrice?.amountMinor).toBe(13000);
    expect(capture({ url: base, offers: child }, base + '?variant=123')).toBeNull();
    expect(capture({ url: base, offers: { ...offer, url: '/p/bag?variant=234' } }, base)).toBeNull();
  });
  it('normalises legacy paths and tracking without collapsing identifying parameters', () => {
    expect(sameSavedUrl(base + '/?msclkid=3&size=9&sku=A', base + '?sku=A&size=9')).toBe(true);
    expect(sameSavedUrl(base + '?sku=A', base + '?sku=a')).toBe(false);
    expect(normalizeSavedUrl(base + '/?code=abc/')).toBe(base + '?code=abc%2F');
  });
});

it('accepts a parent query retaining the model ID while rejecting another model or conflicting colours', () => {
  const page = base + '?color=blue&id=123';
  const data = { offers: { ...offer, url: page } };
  expect(capture(data, page, base + '?id=123')?.canonicalUrl).toBe(page);
  expect(capture(data, page, base + '?id=456')).toBeNull();
  expect(capture(data, page + '&colour=red', base)).toBeNull();
});

it('rejects a recommendation identified by its schema identifier alone', () => {
  expect(capture({ '@id': '/p/another-product#product' }, base)).toBeNull();
});

it('does not revive a range or conflicting variants through a generic price label', () => {
  for (const offers of [[{price:12,priceCurrency:'GBP'}, {price:42,priceCurrency:'GBP'}],
    { '@type':'AggregateOffer', lowPrice:12, highPrice:42, priceCurrency:'GBP' }]) {
    const { document } = parseHTML(`<html><head><meta property="og:type" content="product">
      <meta property="product:price:amount" content="12"><meta property="product:price:currency" content="GBP">
      <script type="application/ld+json">${JSON.stringify({'@type':'Product',name:'Coat',offers})}</script>
      </head><body><main><span class="product-price">£12</span></main></body></html>`);
    expect(extractSavedProduct(document, base)?.savedPrice).toBeUndefined();
  }
});
