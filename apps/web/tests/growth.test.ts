import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { readFileSync } from "node:fs";
import { campaign, internalLink, isQA, recordInstallClick, startAnalytics, storeLink } from "../src/acquisition";
import { compare, minorUnits } from "../src/comparison";
import { inject, pageview } from "@vercel/analytics";

vi.mock("@vercel/analytics", () => ({ inject: vi.fn(), pageview: vi.fn() }));
const host = "https://www.tracercart.com";
const load = (file: string) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Store campaign handling", () => {
  it("preserves tagged handoffs across locales, guides, repeated clicks and reloads", () => {
    const original = new URL("/from/uk-audio-budget-01", host);
    const source = campaign(original);
    const nextPage = new URL(internalLink("/ar/#comparison", source), host);
    expect(nextPage.hash).toBe("#comparison");
    expect(campaign(nextPage)).toBe("uk-audio-budget-01");
    expect(campaign(new URL("/install-click/uk-audio-budget-01", host))).toBe(source);
    const destination = new URL(storeLink(source));
    expect(destination.pathname).toBe("/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm");
    expect(destination.searchParams.get("utm_campaign")).toBe(source);

    vi.stubEnv("PROD", true);
    vi.stubGlobal("location", nextPage);
    recordInstallClick(source);
    recordInstallClick(source);
    expect(pageview).toHaveBeenCalledTimes(2);
    expect(pageview).toHaveBeenLastCalledWith({ path: "/install-click/uk-audio-budget-01" });
    expect(nextPage.pathname).toBe("/ar/");
  });

  it("reports one labelled calculator visit without query values or QA visits", () => {
    vi.stubEnv("PROD", true);
    for (const page of ["ar", "compare"]) {
      for (const source of ["beta-delivery-01", "qa-click"]) {
        const url = new URL("/" + page + "/?campaign=" + source + "&budget=125", host);
        vi.stubGlobal("location", url);
        startAnalytics(campaign(url));
        expect(url.pathname).toBe("/" + page + "/");
      }
    }
    expect(vi.mocked(pageview).mock.calls).toEqual([
      [{path: "/ar/from/beta-delivery-01"}], [{path: "/compare/from/beta-delivery-01"}],
    ]);
  });

  it("uses safe fallback labels and drops malformed tags", () => {
    for (const path of ["/", "/from/private/path", "/?campaign=a%40example.com", "/from/" + "x".repeat(97)]) {
      expect(campaign(new URL(path, host))).toBe("direct");
    }
    expect(campaign(new URL("/compare/", host), "compare-delivered")).toBe("compare-delivered");
    expect(campaign(new URL("/?utm_campaign=budget-test", host))).toBe("budget-test");
    expect(isQA("qa-hero")).toBe(true);
    expect(isQA("qa")).toBe(true);
    expect(isQA("qatar")).toBe(false);
  });
});

describe("Delivered costs", () => {
  it("parses decimal amounts without silently rounding, treating blanks as free or changing currencies", () => {
    for (const text of ["89.95", "89,95", "٨٩٫٩٥", "۸۹٫۹۵"]) expect(minorUnits(text)).toBe(8995);
    for (const text of ["", "   ", "-1", "2.999", "1e3", "1,000", "12345678"]) expect(minorUnits(text)).toBeNull();
    expect(compare(10, 20, 30, 0, null)).toMatchObject({ winner: "tie", room: null });
    expect(compare(8900, 600, 9200, 0, 8500)).toEqual({
      left: 9500, right: 9200, minimum: 9200, winner: "B", gap: 300, room: -700,
    });
  });

  for (const page of ["ar", "compare"]) {
    it(`renders ${page}, resets the inputs and keeps private amounts out of analytics`, async () => {
      const ar = page === "ar";
      const { document, Event } = parseHTML(load("public/" + page + "/index.html"));
      const url = new URL("/" + page + "/" + (ar ? "?campaign=qa-launch" : ""), host);
      vi.stubEnv("PROD", true);
      vi.stubGlobal("document", document);
      vi.stubGlobal("location", url);
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      await import("../src/guide");
      const lookup = (id: string) => document.getElementById(id)!;
      const price = lookup("price-a") as HTMLInputElement;
      const selector = lookup("currency") as HTMLSelectElement;
      const format = (amount: number) => new Intl.NumberFormat(ar ? "ar" : "en-GB", {
        style: "currency", currency: ar ? "SAR" : "GBP",
      }).format(amount);
      expect(document.documentElement.dir).toBe(ar ? "rtl" : "ltr");
      expect(lookup("comparison").hidden).toBe(false);
      expect(lookup("best").textContent).toBe(format(92));
      expect(lookup("room").textContent).toContain(format(7));
      price.value = ar ? "٣٠٫٢٥" : "30.25";
      price.dispatchEvent(new Event("input", { bubbles: true }));
      expect(lookup("best").textContent).toBe(format(36.25));
      expect(lookup("room").textContent).toContain(format(48.75));
      selector.options[2]!.selected = true;
      price.value = "-2";
      price.dispatchEvent(new Event("input", { bubbles: true }));
      expect(price.getAttribute("aria-invalid")).toBe("true");
      expect(lookup("best").textContent).toBe("—");
      lookup("comparison").querySelector("button")!.click();
      expect(lookup("best").textContent).toBe(format(92));
      expect(price.value).toBe("89");
      expect(selector.value).toBe(ar ? "SAR" : "GBP");

      const source = ar ? "qa-launch" : "compare-delivered";
      const link = lookup("install") as HTMLAnchorElement;
      expect(link.href).toBe(storeLink(source));
      const alternate = document.querySelector<HTMLAnchorElement>(".top-links a")!;
      expect(campaign(new URL(alternate.href, host))).toBe(source);
      link.click();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(inject).toHaveBeenCalledTimes(ar ? 0 : 1);
      expect(vi.mocked(pageview).mock.calls).toEqual(ar ? [] : [
        [{ path: "/compare/" }], [{ path: "/install-click/compare-delivered" }],
      ]);
    });
  }
});

it("ships matching canonicals for all indexable HTML routes and explicit calculator rewrites", () => {
  const rewriteConfig = JSON.parse(load("vercel.json"));
  const links = [...load("public/sitemap.xml").matchAll(/<loc>(.*?)<\/loc>/g)].map(match => new URL(match[1]!));
  expect(links.length).toBeGreaterThanOrEqual(7);
  for (const url of links) {
    const page = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
    const html = load(url.pathname === "/" ? "index.html" : "public" + page);
    expect(html).toContain('rel="canonical" href="' + url.href + '"');
    if (["/ar/", "/compare/"].includes(url.pathname)) {
      for (const source of [url.pathname, url.pathname.slice(0, -1)]) {
        expect(rewriteConfig.rewrites).toContainEqual({ source, destination: page });
      }
    }
  }
});

it("includes the local-save notice in guides and calculators without a browser status probe", async () => {
  const { withAvailability } = await import("../src/availability");
  const pages = ["index.html", "public/ar/index.html", "public/compare/index.html",
    "public/guides/compare-headphone-prices.html", "public/guides/carted-alternative-chrome.html",
    "public/guides/save-products-from-different-shops.html", "public/guides/google-universal-cart-uk.html"];
  for (const file of pages) {
    const html = load(file);
    const paused = withAvailability(html, true);
    expect(paused.match(/class="service-note"/g)).toHaveLength(1);
    if (file === "public/ar/index.html") {
      expect(paused).toContain("حفظ المنتجات على جهازك واستخدام الحاسبة");
      expect(paused).toContain("حماية المشتريات غير متاحة مؤقتًا");
    } else {
      expect(paused).toContain("still save products on this device");
      expect(paused).toContain("price checks, alerts and purchase protection are temporarily unavailable");
    }
    expect(withAvailability(html, false)).toBe(html);
  }
});
