import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { extractSavedProduct } from '../retailers/watchlistExtractor';

const url = 'https://store.example/en-gb/p/clothing/knitted-jumper-deep-blue-9023456789/';
const gallery = '<img src="/gallery/jumper-blue.jpg" alt="Deep Blue - Knitted Jumper - 0">';
const label = '<h3>Product No.</h3> 9023456789';
function capture(body: string, page = url) {
  const { document } = parseHTML(`<html><head><title>knitted jumper - Deep Blue | Shop</title></head>
    <body><main>${body}</main></body></html>`);
  return extractSavedProduct(document, page);
}
describe('article details before buy-box hydration', () => {
  it('cross-checks a labelled identifier and gallery when title and colour are reversed', () => {
    const result = capture(gallery + label + '<aside><span data-price="5">£5</span></aside>');
    expect(result).toMatchObject({ name: 'knitted jumper', sku: '9023456789', colour: 'Deep Blue',
      imageUrl: 'https://store.example/gallery/jumper-blue.jpg', availability: 'unknown' });
    expect(result?.savedPrice).toBeUndefined();
  });
  it('reads an accessible current price and stock signal', () => {
    expect(capture(gallery + label + '<span aria-label="Current price: €49,95"></span><p>Sold out</p>'))
      .toMatchObject({ savedPrice: { amountMinor: 4995, currency: 'EUR' }, availability: 'out_of_stock' });
  });
  it.each([gallery, label, gallery + label.replace('9023','9024'), gallery.replace('Deep Blue', 'Red') + label,
    gallery + '<aside>' + label + '</aside>', '<div class="product-card">' + gallery + label + '</div>'])('rejects insufficient evidence %s', body => {
    expect(capture(body)).toBeNull();
  });
  it.each(['From £19', '£15 – £25', '£12 per month', '3 instalments of £9', '£3 delivery', 'Was £45', '$80'])('does not borrow an ambiguous price from %s', price => {
    expect(capture(gallery + label + '<span data-testid="product-price">' + price + '</span>')?.savedPrice).toBeUndefined();
  });
  it('does not pick the first of conflicting displayed amounts', () => {
    expect(capture(gallery + label + '<span data-price="6"></span><span data-price="60"></span>')?.savedPrice).toBeUndefined();
  });
  it('handles numeric SKU and a plain specification with lower-case currency', () => {
    const json = { '@type':'Product', name:'Jumper', sku:9023456789, offers:{priceSpecification:{price:49,priceCurrency:'eur'}} };
    expect(capture(`<script type="application/ld+json">${JSON.stringify(json)}</script>`))
      .toMatchObject({sku:'9023456789',savedPrice:{amountMinor:4900,currency:'EUR'}});
  });
});

it('distinguishes a catalogue detail with a verified specification table from a grid', () => {
  const article = '<article><h1>Knitted Jumper</h1><img src="/jumper.jpg" alt="Knitted Jumper">' +
    '<span class="price">£45</span><p>In stock (3 available)</p>' +
    '<table><tr><th>SKU</th><td>BLUE01</td></tr></table></article>';
  const page = 'https://store.example/catalogue/jumper/index.html';
  expect(capture(article, page)).toMatchObject({sku:'BLUE01',savedPrice:{amountMinor:4500},availability:'in_stock'});
  expect(capture(article + article, page)).toBeNull();
  expect(capture(article.replace('SKU','Shipping'), page)).toBeNull();
  expect(capture(article, page + '?q=jumper')).toBeNull();
  expect(capture(article, page.replace('catalogue','search'))).toBeNull();
});
