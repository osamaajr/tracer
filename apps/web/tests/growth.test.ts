import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
  it("preserves tagged handoffs across guides, repeated clicks and reloads", () => {
    const original = new URL("/from/uk-audio-budget-01", host);
    const source = campaign(original);
    const nextPage = new URL(internalLink("/compare/#comparison", source), host);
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
    expect(nextPage.pathname).toBe("/compare/");
  });

  it("reports one labelled calculator visit without query values or QA visits", () => {
    vi.stubEnv("PROD", true);
    for (const source of ["beta-delivery-01", "qa-click"]) {
      const url = new URL("/compare/?campaign=" + source + "&budget=125", host);
      vi.stubGlobal("location", url);
      startAnalytics(campaign(url));
      expect(url.pathname).toBe("/compare/");
    }
    expect(vi.mocked(pageview).mock.calls).toEqual([
      [{ path: "/compare/from/beta-delivery-01" }],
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
    for (const text of ["89.95", "89,95"]) expect(minorUnits(text)).toBe(8995);
    for (const text of ["", "   ", "-1", "2.999", "1e3", "1,000", "12345678"]) expect(minorUnits(text)).toBeNull();
    expect(compare(10, 20, 30, 0, null)).toMatchObject({ winner: "tie", room: null });
    expect(compare(8900, 600, 9200, 0, 8500)).toEqual({
      left: 9500, right: 9200, minimum: 9200, winner: "B", gap: 300, room: -700,
    });
  });

  for (const qa of [true, false]) {
    it(`renders the calculator, resets inputs and keeps amounts private (QA ${qa})`, async () => {
      const { document, Event } = parseHTML(load("public/compare/index.html"));
      const url = new URL(qa ? "/compare/?campaign=qa-launch" : "/compare/", host);
      vi.stubEnv("PROD", true);
      vi.stubGlobal("document", document);
      vi.stubGlobal("location", url);
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      await import("../src/guide");
      const lookup = (id: string) => document.getElementById(id)!;
      const price = lookup("price-a") as HTMLInputElement;
      const selector = lookup("currency") as HTMLSelectElement;
      const format = (amount: number) => new Intl.NumberFormat("en-GB", {
        style: "currency", currency: "GBP",
      }).format(amount);
      expect(document.documentElement.dir).toBe("ltr");
      expect(lookup("comparison").hidden).toBe(false);
      expect(lookup("best").textContent).toBe(format(92));
      expect(lookup("room").textContent).toContain(format(7));
      price.value = "30.25";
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
      expect(selector.value).toBe("GBP");

      const source = qa ? "qa-launch" : "compare-delivered";
      const link = lookup("install") as HTMLAnchorElement;
      expect(link.href).toBe(storeLink(source));
      const guide = document.querySelector<HTMLAnchorElement>(".resource-links a")!;
      expect(campaign(new URL(guide.href, host))).toBe(source);
      link.click();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(inject).toHaveBeenCalledTimes(qa ? 0 : 1);
      expect(vi.mocked(pageview).mock.calls).toEqual(qa ? [] : [
        [{ path: "/compare/" }], [{ path: "/install-click/compare-delivered" }],
      ]);
    });
  }
});

it("ships matching canonicals for all indexable HTML routes and explicit calculator rewrites", () => {
  const rewriteConfig = JSON.parse(load("vercel.json"));
  const links = [...load("public/sitemap.xml").matchAll(/<loc>(.*?)<\/loc>/g)].map(match => new URL(match[1]!));
  expect(links.map(link => link.pathname)).toContain("/compare/");
  expect(links.length).toBeGreaterThanOrEqual(6);
  for (const url of links) {
    const page = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
    const html = load(url.pathname === "/" ? "index.html" : "public" + page);
    expect(html).toContain('rel="canonical" href="' + url.href + '"');
    expect(html).not.toMatch(/service-note|after (you buy|checkout)|purchase protection|already bought|\/ar\/|\p{Script=Arabic}/iu);
    if (url.pathname === "/compare/") {
      for (const source of [url.pathname, url.pathname.slice(0, -1)]) {
        expect(rewriteConfig.rewrites).toContainEqual({ source, destination: page });
      }
    }
  }
});

it("sends old calculator links to English without shipping another locale", () => {
  const { redirects } = JSON.parse(load("vercel.json"));
  for (const source of ["/ar", "/ar/", "/ar/index.html"]) {
    expect(redirects).toContainEqual({ source, destination: "/compare/", permanent: true });
  }
  expect(load("public/sitemap.xml")).not.toContain("/ar/");
  expect(load("vite.config.ts")).not.toContain('"ar/index.html"');
});

it("keeps the original homepage, its two Store links and the Saved and Collections walkthrough", async () => {
  const location = new URL("/?campaign=qa-home", host);
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", { location });
  const { App } = await import("../src/App");
  const html = renderToStaticMarkup(createElement(App));
  expect(html).not.toMatch(/service-note|landing-after|already bought|purchase protection|after checkout|dashboard|\/ar\/|\p{Script=Arabic}/iu);
  expect(html).not.toMatch(/hero-tools|desktop-link|\/compare\/|compare-headphone|Saved items sync again|Price checks paused/i);
  const { document } = parseHTML(html);
  expect(document.querySelector("h1")?.textContent).toBe("One list for everything you might buy.");
  expect(document.querySelector("video source")?.getAttribute("type")).toBe("video/mp4");
  expect([...document.querySelectorAll("h3")].map(node => node.textContent)).toEqual([
    "Keep every find in one place.",
    "Let Tracer check for price drops.",
    "Go straight back to the shop.",
    "Group finds into collections.",
  ]);
  const links = document.querySelectorAll("a.header-cta, a.hero-cta");
  expect(links.length).toBe(2);
  for (const link of links) expect(link.getAttribute("href")).toBe(storeLink("qa-home"));
});

it("drops a legacy dashboard query before running analytics", async () => {
  const replace = vi.fn();
  vi.stubEnv("PROD", true);
  vi.stubGlobal("location", { pathname: "/dashboard", href: host + "/dashboard?purchase=old-id", replace });
  await import("../src/main");
  expect(replace).toHaveBeenCalledWith("/");
  expect(inject).not.toHaveBeenCalled();
  expect(pageview).not.toHaveBeenCalled();
});

it("explains the live database and recovery copies on the privacy page", async () => {
  const location = new URL("/privacy", host);
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", { location });
  const { App } = await import("../src/App");
  const html = renderToStaticMarkup(createElement(App));
  expect(html).toContain("Supabase in London");
  expect(html).toContain("encrypted recovery backups");
  expect(html).not.toContain("for a planned move");
});
