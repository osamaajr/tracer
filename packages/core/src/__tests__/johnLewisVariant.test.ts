import { parseHTML } from "linkedom";
import { expect, it } from "vitest";
import { extractJohnLewisProductFromDocument, extractSavedProduct, gbp } from "../index";

const url = "https://www.johnlewis.com/headphones/black/p1234567";
const other = url.replace("/black/", "/pink/");
const black = {
  "@type": "Product", url, name: "Headphones, Black",
  offers: [{ url, sku: "black-01", price: "298.00", priceCurrency: "GBP", availability: "https://schema.org/InStock" }],
};
const pink = {
  "@type": "Product", url: other, name: "Headphones, Pink",
  offers: [{ url: other, sku: "pink-01", price: "199.00", priceCurrency: "GBP" }],
};
function page(hasVariant: unknown[]) {
  const group = { "@type": "ProductGroup", url: url.replace("/black/", "/"), productGroupID: "1234567", hasVariant };
  return parseHTML('<html><head><link rel="canonical" href="' + url + '"><script type="application/ld+json">' +
    JSON.stringify(group) + '</script></head><body><main><h1>Headphones, Black</h1><span class="price">£9.99</span></main></body></html>').document;
}
it("uses the same colour, price and identifiers when saving and when checking off-device", () => {
  const document = page([pink, black]);
  const identity = { externalProductId: "p1234567", sku: "black-01", availability: "in_stock" };
  expect(extractSavedProduct(document, url + "?utm_source=test")).toMatchObject({
    ...identity, name: black.name, savedPrice: gbp(29800), canonicalUrl: url,
  });
  expect(extractJohnLewisProductFromDocument(document, url)).toMatchObject({
    ...identity, productName: black.name, price: gbp(29800), productUrl: url,
  });
});
it.each([
  { variants: [pink] },
  { variants: [{ ...black, offers: [{ ...black.offers[0], price: "" }] }] },
  { variants: [{ ...black, offers: [{ ...black.offers[0], price: "$9.99" }] }] },
  { variants: [black, black] },
  { variants: [{ ...black, offers: pink.offers }] },
  { variants: [{ ...black, offers: [{ ...black.offers[0], priceCurrency: "EUR" }] }] },
  { variants: [{ ...black, offers: [...black.offers, ...black.offers] }] },
])("ignores other colours and ambiguous prices instead of reading incidental amounts %#", ({ variants }) => {
  const document = page(variants);
  expect(extractSavedProduct(document, url)).toBeNull();
  expect(extractJohnLewisProductFromDocument(document, url)).toBeNull();
});
