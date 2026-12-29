import { inject, pageview } from "@vercel/analytics";

const store = "https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm";

// Forward only public campaign slugs. Never use a referrer, a shopping URL or a
// calculator input as a marketing tag. Old /install-click links can be reloaded.
export function campaign(url: URL, fallback = "direct") {
  const path = /^\/(?:from|install-click)\/([a-z0-9-]{1,96})\/?$/.exec(url.pathname);
  if (path?.[1]) return path[1];
  const slug = url.searchParams.get("campaign") ?? url.searchParams.get("utm_campaign");
  return slug && /^[a-z0-9-]{1,96}$/.test(slug) ? slug : fallback;
}

export function internalLink(path: string, source: string) {
  if (source === "direct") return path;
  const url = new URL(path, "https://www.tracercart.com");
  url.searchParams.set("campaign", source);
  return url.pathname + url.search + url.hash;
}

export function storeLink(source: string) {
  const url = new URL(store);
  url.searchParams.set("utm_source", "tracercart");
  url.searchParams.set("utm_medium", "website");
  url.searchParams.set("utm_campaign", source);
  return url.href;
}

export function isQA(source: string) {
  return source === "qa" || source.startsWith("qa-");
}

export function startAnalytics(source: string) {
  if (!import.meta.env.PROD || isQA(source)) return;
  // A handoff is its own virtual page view. Do not replace the page's URL,
  // which would lose the open guide, language and campaign on reload.
  inject({ disableAutoTrack: true });
  const path = location.pathname.startsWith("/install-click/") ? "/" : location.pathname;
  // Give tagged calculator visits a distinct path in Vercel without adding
  // a second page view, copying arbitrary parameters or changing the address.
  const tagged = /^\/(ar|compare)\/?$/.exec(path);
  const explicit = campaign(new URL(location.href));
  pageview({ path: tagged && explicit === source && explicit !== "direct"
    ? "/" + tagged[1] + "/from/" + source : path });
}

export function recordInstallClick(source: string) {
  if (!import.meta.env.PROD || isQA(source)) return;
  pageview({ path: "/install-click/" + source });
}

export async function copyDesktopLink(button: HTMLButtonElement, source: string, arabic = false) {
  const url = new URL(internalLink(arabic ? "/ar/" : "/", source), "https://www.tracercart.com");
  try {
    await navigator.clipboard.writeText(url.href);
    button.textContent = arabic ? "تم نسخ الرابط" : "Link copied";
  } catch {
    button.textContent = url.href;
  }
}
