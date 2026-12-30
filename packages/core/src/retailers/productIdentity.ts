import { normalizePublicStoreUrl } from './urlSafety';

const colourToken = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, '');

function comparableQuery(url: URL): string {
  const params = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (/^colou?r$/i.test(key)) params.append('color', colourToken(value));
    else params.append(key, value);
  }
  params.sort();
  return params.toString();
}

/** Keep unrecognised parameters significant. Only a neutral parent may omit selection. */
export function productIdentity(page: URL, canonical: URL, baseUrl: string) {
  const active = comparableQuery(page);
  const parent = comparableQuery(canonical);
  const colours = [...page.searchParams].filter(([key]) => /^colou?r$/i.test(key));
  const colour = colours[0]?.[1];
  const unselected = new URL(page);
  for (const key of [...unselected.searchParams.keys()]) {
    if (/^(?:variant|colou?r|size|sku)$/i.test(key)) unselected.searchParams.delete(key);
  }
  const neutral = comparableQuery(unselected);
  const cache = new Map<string, URL | null>();
  function resolve(raw: unknown) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    if (!cache.has(raw)) {
      try {
        const candidate = normalizePublicStoreUrl(new URL(raw, baseUrl).href, { expectedHost: page.hostname });
        cache.set(raw, new URL(candidate.url));
      } catch { cache.set(raw, null); }
    }
    return cache.get(raw);
  }
  function exact(raw: unknown, allowLocale = false) {
    const url = resolve(raw);
    if (!url || comparableQuery(url) !== active) return false;
    if (url.pathname === page.pathname || url.pathname === canonical.pathname && page.pathname.endsWith(canonical.pathname)) return true;
    // A variant nested in a verified group may omit the page's locale.
    return allowLocale && page.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/products?\/)/i, '') === url.pathname;
  }
  function matches(raw: unknown) {
    const url = resolve(raw);
    return Boolean(url && (exact(raw) || (url.pathname === canonical.pathname && (!url.search || comparableQuery(url) === neutral))));
  }
  return {
    exact, matches, colour,
    isChildOffer(raw: unknown) {
      const url = resolve(raw);
      return Boolean(!active && url && url.pathname === canonical.pathname && url.search &&
        [...url.searchParams.keys()].every(key => /^(?:variant|sku|colou?r|size)$/i.test(key)));
    },
    conflictingCanonical: Boolean(parent && parent !== active && parent !== neutral) ||
      new Set(colours.map(([, value]) => colourToken(value))).size > 1,
    matchesColour: (value: string) => Boolean(colour && colourToken(value) === colourToken(colour)),
  };
}
