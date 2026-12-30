// Some product pages ship their details and gallery before the buy box.
// Require agreement between the URL, a labelled article number and the gallery.
export function articleDetail(document: Document, path: string, title: string | undefined) {
  const id = path.match(/(?:^|[-/.])(\d{6,16})(?:\.html)?\/?$/i)?.[1];
  const root = document.querySelector('main, [role="main"]') ?? document.body;
  if (!id || !root) return null;
  const excluded = 'aside, nav, li, [hidden], [aria-hidden="true"], [class*="recommend" i], [class*="product-card" i], [class*="product-tile" i]';
  const labelled = Array.from(root.querySelectorAll('h2, h3, h4, dt, strong, [itemprop="sku"]')).some(node => {
    if (node.closest(excluded)) return false;
    if (node.matches('[itemprop="sku"]')) return (node.getAttribute('content') || node.textContent)?.trim() === id;
    const label = node.textContent?.trim() ?? '';
    const match = /^(?:(?:product|article|item|style)\s*(?:no\.?|number|code|id)|sku)\s*[:#]?\s*(\d*)$/i.exec(label);
    if (!match) return false;
    const adjacent = node.nextSibling?.textContent?.trim() || node.nextElementSibling?.textContent?.trim();
    return (match[1] || adjacent) === id;
  });
  if (!labelled) return null;
  const heading = root.querySelector('h1')?.textContent?.trim();
  const name = heading || (title || document.title)?.split(/\s+\|\s+/)[0]?.trim();
  if (!name || name.length < 3 || name.length > 180) return null;
  const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
  for (const image of root.querySelectorAll('img[alt]')) {
    if (image.closest('aside, nav, [class*="recommend" i], [class*="product-card" i], [class*="product-tile" i]')) continue;
    const alt = image.getAttribute('alt')?.trim() ?? '';
    const src = image.getAttribute('src') || image.getAttribute('data-src');
    if (!src) continue;
    const [colour, item] = alt.replace(/\s+-\s+\d+$/, '').split(/\s+-\s+/);
    if (colour && item && colour.length <= 50 && normalize(name) === normalize(item + ' - ' + colour)) {
      return { id, name: name.slice(0, name.lastIndexOf(' - ')), colour, image: src };
    }
    if (normalize(alt) === normalize(name)) return { id, name, image: src };
  }
  return null;
}

/** A single detail article can live below /catalogue/ with no schema markup. */
export function specificationDetail(document: Document) {
  const root = document.querySelector('main, [role="main"]') ?? document.body;
  const headings = root?.querySelectorAll('h1');
  const heading = headings?.length === 1 ? headings[0] : null;
  const name = heading?.textContent?.trim();
  const article = heading?.closest('article');
  if (!article || !name || name.length < 3 || article.closest('aside, li, [hidden], [class*="recommend" i]')) return null;
  if (!document.title.toLowerCase().includes(name.toLowerCase())) return null;
  const specs = Array.from(article.querySelectorAll('th, dt')).filter(label =>
    /^(?:sku|upc|isbn|gtin|article number|product code)\s*:?$/i.test(label.textContent?.trim() ?? '') &&
    label.closest('article') === article);
  const id = specs.length === 1 ? specs[0]?.nextElementSibling?.textContent?.trim() : null;
  if (!id || !/^[a-z0-9_-]{4,40}$/i.test(id)) return null;
  const image = Array.from(article.querySelectorAll('img[alt][src]')).find(node =>
    node.closest('article') === article && node.getAttribute('alt')?.trim().toLowerCase() === name.toLowerCase());
  const src = image?.getAttribute('src');
  if (!src || !article.querySelector('[class*="price" i], [itemprop="price"], [data-price]')) return null;
  return { name, id, image: src, colour: undefined };
}
