import "./landing-b.css";
import { availabilityMessage, monitoringOutage } from "./availability";
import tracerDemoVideo from "./assets/demo/tracer-demo.mp4";
import tracerDemoPoster from "./assets/demo/tracer-demo-poster.webp";
import landingWordmark from "./assets/landing-b/tracer-wordmark-outline-transparent.webp";
import productHeadphones from "./assets/product-headphones.webp";
import productDeskLamp from "./assets/products/desk-lamp.webp";
import productDaypack from "./assets/products/daypack.webp";
import productEspressoMachine from "./assets/products/espresso-machine.webp";
import productRunningTrainers from "./assets/products/running-trainers.webp";
import tracerLogo from "./assets/tracer-logo.png";
import tracerWordmark from "./assets/tracer-wordmark.png";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { initializeScrollReveal } from "./scroll-reveal";
import {
  ArrowDown,
  ArrowRight,
  Bookmark,
  Folder,
  ChevronRight,
  CheckCircle2,
  ExternalLink,
  Globe2,
  MoreHorizontal,
} from "lucide-react";

import { campaign, copyDesktopLink, internalLink, recordInstallClick, storeLink } from "./acquisition";

const source = campaign(new URL(location.href));
const storeUrl = storeLink(source);

function withCampaign(path: string) {
  return internalLink(path, source);
}

function trackStoreClick() {
  recordInstallClick(source);
}

export function App() {
  const pathname = normalisePathname(window.location.pathname);
  const isDashboard = pathname.startsWith("/dashboard");
  useEffect(() => {
    if (isDashboard) window.location.replace("/");
  }, [isDashboard]);

  if (isDashboard) return null;
  if (pathname === "/landing-b") return <LandingPageB />;
  if (pathname === "/contact") return <ContactPage />;
  if (pathname === "/privacy") return <PrivacyPage />;
  if (pathname === "/terms") return <TermsPage />;
  return <LandingPageB />;
}

function normalisePathname(pathname: string): string {
  if (pathname === "/") return pathname;
  return pathname.replace(/\/+$/, "") || "/";
}

function LandingPageB() {
  const skyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const page = document.querySelector<HTMLElement>(".landing-shell-b");
    if (!page) return;
    return initializeScrollReveal(page);
  }, []);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let previousShift: number | undefined;
    const updateSky = () => {
      frame = 0;
      const shift = Math.min(window.scrollY * 0.035, 24);
      if (shift !== previousShift && skyRef.current) {
        skyRef.current.style.setProperty("--landing-b-sky-shift", `${shift}px`);
        previousShift = shift;
      }
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(updateSky);
    };

    const updateMotion = () => {
      if (reducedMotion.matches) {
        window.removeEventListener("scroll", onScroll);
        window.cancelAnimationFrame(frame);
        frame = 0;
        previousShift = undefined;
        skyRef.current?.style.removeProperty("--landing-b-sky-shift");
      } else {
        updateSky();
        window.addEventListener("scroll", onScroll, { passive: true });
      }
    };
    updateMotion();
    reducedMotion.addEventListener("change", updateMotion);
    return () => {
      reducedMotion.removeEventListener("change", updateMotion);
      window.removeEventListener("scroll", onScroll);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <main className="landing-shell landing-shell-b">
      <div className="landing-b-sky" ref={skyRef}>
        <LandingHeader />
        <AvailabilityNotice />
        <HeroSectionB />
        <div className="landing-b-cloud-bridge" aria-hidden="true" />
      </div>
      <LandingBValueStatement />
      <LandingBFeatures />
      <LandingBAward />
      <Footer landingB />
    </main>
  );
}

function AvailabilityNotice() {
  if (!monitoringOutage) return null;
  return <p className="service-note" role="note" data-nosnippet="">{availabilityMessage(false, false)}</p>;
}

function HeroSectionB() {
  return (
    <section className="hero landing-b-hero" id="install">
      <div className="hero-copy">
        <h1>{monitoringOutage ? "One list for everything you might buy." : "Stop checking if it’s on sale."}</h1>
        <p className="hero-text">
          Keep products from different shops in one wishlist. {monitoringOutage
            ? "Save the exact listings on your device and reopen them to check today’s prices."
            : "Turn on price alerts and Tracer can tell you when a saved item costs less."}
        </p>
        <a className="primary-button hero-cta" href={storeUrl} target="_blank" rel="noopener noreferrer" onClick={trackStoreClick}>
          <ChromeMark />
          Add to Chrome — free
        </a>
        <div className="hero-tools">
          <span>Desktop Chrome · No Tracer account needed</span>
          <button className="desktop-link" type="button" aria-live="polite" onClick={event => void copyDesktopLink(event.currentTarget, source)}>
            Copy link for desktop
          </button>
          <div>
            <a href={withCampaign("/compare/")}>Compare prices with delivery</a>
            <a href={withCampaign("/ar/")} lang="ar" hrefLang="ar">العربية</a>
          </div>
        </div>
      </div>
      <div className="hero-stage landing-b-hero-stage" aria-label="Example watchlist and price alert">
        <HeroMonitoringVisual />
      </div>
    </section>
  );
}

function LandingBAward() {
  return (
    <section className="landing-b-recognition" aria-label="Recognition">
      <a
        className="landing-b-award"
        href="https://applauncher.dev/best/week/2026-W47/#app-tracer"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Tracer, Best of the week on AppLauncher, 16–22 November 2026. Read the feature (opens in a new tab)."
      >
        <AwardLaurel />
        <span className="landing-b-award-copy">
          <span className="landing-b-award-source">Featured by AppLauncher</span>
          <span className="landing-b-award-title">Best of the week</span>
          <span className="landing-b-award-date">16–22 November 2026 <ArrowRight size={12} aria-hidden="true" /></span>
        </span>
        <AwardLaurel mirrored />
      </a>
    </section>
  );
}

function AwardLaurel({ mirrored = false }: { mirrored?: boolean }) {
  return (
    <svg className="landing-b-award-laurel" width="32" height="76" viewBox="0 0 32 76" fill="none" aria-hidden="true">
      <g transform={mirrored ? "translate(32 0) scale(-1 1)" : undefined}>
        <path d="M29 72C6 59 4 29 23 5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M22 8C15 8 13 13 15 19C21 17 24 13 22 8ZM12 21C5 22 4 28 7 33C13 30 15 26 12 21ZM7 36C1 40 3 46 8 49C12 44 12 40 7 36ZM10 51C6 57 10 62 16 62C18 56 16 52 10 51ZM19 63C18 70 23 73 29 71C28 65 24 62 19 63ZM17 20C24 20 26 24 24 29C18 28 15 25 17 20ZM11 34C18 32 22 35 21 41C15 42 11 40 11 34ZM13 48C19 44 24 46 25 52C20 55 15 54 13 48ZM21 60C26 55 31 56 32 62C28 66 24 65 21 60Z" fill="currentColor" />
      </g>
    </svg>
  );
}

interface FloatingAlertCardProps {
  className: string;
  copy: ReactNode;
  icon: ReactNode;
  time: string;
  title: string;
  tone: "red" | "blue" | "amber";
}

function FloatingAlertCard({ className, copy, icon, time, title, tone }: FloatingAlertCardProps) {
  return (
    <article className={`landing-b-alert-card landing-b-hover-card ${className}`} tabIndex={0}>
      <span className="landing-b-rays" aria-hidden="true"><i /><i /><i /></span>
      <span className={`landing-b-alert-icon landing-b-alert-icon-${tone}`}>{icon}</span>
      <div className="landing-b-alert-copy"><strong>{title}</strong><p>{copy}</p></div>
      <time>{time}</time>
    </article>
  );
}

function HeroMonitoringVisual() {
  return (
    <div className="landing-b-card-scene">
      <article className="landing-b-watch-card landing-b-hover-card" tabIndex={0}>
        <header>
          <img src={landingWordmark} alt="Tracer" width={592} height={195} />
          <MoreHorizontal aria-hidden="true" size={20} />
        </header>
        <div className="landing-b-watch-body">
          <span className="landing-b-watch-icon"><Bookmark aria-hidden="true" size={25} /></span>
          <div>
            <h2>{monitoringOutage ? "Saved on this device" : "Watching your item"}</h2>
            <p>{monitoringOutage ? "Reopen the listing to check the latest price." : "Tracer keeps checking the price of your saved item."}</p>
          </div>
        </div>
        <footer>
          <span><CheckCircle2 aria-hidden="true" size={14} />Saved</span>
          <span>{monitoringOutage ? "Alerts paused" : "Price alerts on"}</span>
        </footer>
      </article>

      <FloatingAlertCard
        className="landing-b-alert-price"
        copy={monitoringOutage ? "Return to the shop to check." : "This item is now £28 less."}
        icon={<ArrowDown aria-hidden="true" size={24} />}
        time={monitoringOutage ? "" : "2h ago"}
        title={monitoringOutage ? "Price checks paused" : "Price drop detected"}
        tone="red"
      />
      <FloatingAlertCard
        className="landing-b-alert-up"
        copy={<><span>Keep products from different</span><br />shops in one place.</>}
        icon={<Globe2 aria-hidden="true" size={24} />}
        time="Just now"
        title="Saved from different shops"
        tone="blue"
      />
      <FloatingAlertCard
        className="landing-b-alert-return"
        copy="Your running trainers are now in Weekend."
        icon={<Folder aria-hidden="true" size={23} />}
        time="Just now"
        title="Added to collection"
        tone="amber"
      />
    </div>
  );
}

function LandingBValueStatement() {
  const demoVideoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = demoVideoRef.current;
    if (!video || !("IntersectionObserver" in window)) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let manuallyPaused = false;
    let inView = false;
    const onPause = () => {
      if (inView && !document.hidden && !motion.matches && !video.ended) manuallyPaused = true;
    };
    const onPlay = () => { manuallyPaused = false; };
    const updatePlayback = () => {
      if (inView && !document.hidden) {
        if (motion.matches || manuallyPaused || video.ended || !video.paused) return;
        // Keep controls available if the browser declines muted inline autoplay.
        void video.play().catch(() => undefined);
      } else {
        video.pause();
      }
    };
    const onMotionChange = () => {
      if (motion.matches) video.pause();
      else updatePlayback();
    };
    // Buffer before the player arrives, without downloading it at startup.
    const preloadObserver = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      if (!motion.matches && video.paused && video.readyState === 0) {
        video.preload = "auto";
      }
      preloadObserver.disconnect();
    }, { rootMargin: "450px 0px" });
    const playbackObserver = new IntersectionObserver(([entry]) => {
      inView = Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.25);
      updatePlayback();
    }, { rootMargin: "-100px 0px 0px", threshold: [0, 0.25] });
    motion.addEventListener("change", onMotionChange);
    video.addEventListener("pause", onPause);
    video.addEventListener("play", onPlay);
    preloadObserver.observe(video);
    playbackObserver.observe(video);
    document.addEventListener("visibilitychange", updatePlayback);
    return () => {
      preloadObserver.disconnect();
      playbackObserver.disconnect();
      motion.removeEventListener("change", onMotionChange);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("play", onPlay);
      document.removeEventListener("visibilitychange", updatePlayback);
      video.pause();
    };
  }, []);

  return (
    <section className="landing-b-value">
      <h2>No more scattered wishlists, bookmarks, or tabs.</h2>
      <p className="landing-b-watchlist-note">{monitoringOutage
        ? "Save the listings you’re comparing and group them into collections. The video also shows price checks, which are temporarily paused."
        : "Save the exact listings you’re comparing. Turn on background checks for supported products and get price alerts when Chrome syncs. Some shops block checks."}</p>
      <div className="landing-b-video" role="region" aria-label="Tracer product demo">
        <video
          ref={demoVideoRef}
          className="landing-b-demo-video"
          width={1920}
          height={1242}
          controls
          muted
          playsInline
          preload="none"
          poster={tracerDemoPoster}
          aria-label="See Tracer in action"
        >
          <source src={tracerDemoVideo} type="video/mp4" />
          Your browser doesn’t support this video. <a href={tracerDemoVideo}>Watch the demo</a>.
        </video>
      </div>
      <p className="landing-b-watchlist-note landing-b-install-note">
        Once installed, open a product page in Chrome, open Tracer from the extensions menu, and choose <strong>Save to Tracer</strong>.
      </p>
    </section>
  );
}

function LandingBFeatures() {
  return (
    <section className="landing-b-body-section landing-b-features" aria-label="Tracer benefits">
      <div className="landing-b-editorial-features">
        <article className="landing-b-editorial-feature">
          <div className="landing-b-editorial-copy">
            <h3>Keep every find in one place.</h3>
            <p>Save products from supported shopping pages and pick up where you left off.</p>
          </div>
          <div className="landing-b-feature-visual landing-b-save-visual" aria-label="Tracer saved items example">
            <div className="landing-b-save-card">
              <header>
                <span className="landing-b-save-mark"><Bookmark aria-hidden="true" size={20} /></span>
                <div><strong>Saved items</strong><p>Your finds. One happy place.</p></div>
                <span className="landing-b-save-count">12 items</span>
              </header>
              <div className="landing-b-save-products">
                <div className="landing-b-save-product">
                  <div className="landing-b-save-thumbnail landing-b-save-thumbnail-blue"><img src={productHeadphones} alt="Black wireless headphones" width={400} height={400} loading="lazy" decoding="async" /></div>
                  <strong>Headphones</strong><span>£349.99</span>
                </div>
                <div className="landing-b-save-product">
                  <div className="landing-b-save-thumbnail landing-b-save-thumbnail-sand"><img src={productDeskLamp} alt="Ivory adjustable desk lamp" width={400} height={400} loading="lazy" decoding="async" /></div>
                  <strong>Desk lamp</strong><span>£48.00</span>
                </div>
                <div className="landing-b-save-product">
                  <div className="landing-b-save-thumbnail landing-b-save-thumbnail-green"><img src={productDaypack} alt="Sage green canvas daypack" width={400} height={400} loading="lazy" decoding="async" /></div>
                  <strong>Daypack</strong><span>£84.50</span>
                </div>
              </div>
              <footer><span className="landing-b-save-watching"><i aria-hidden="true" />{monitoringOutage ? "Saved locally" : "Watching for price drops"}</span><span>Across shops <Globe2 aria-hidden="true" size={13} /></span></footer>
            </div>
          </div>
        </article>

        {!monitoringOutage && (
        <article className="landing-b-editorial-feature landing-b-editorial-feature-reversed">
          <div className="landing-b-editorial-copy">
            <h3 style={{ whiteSpace: "normal", textWrap: "balance" }}>Let Tracer check for price drops.</h3>
            <p>See what changed from the last verified price. Open the shop to check the current price and delivery cost.</p>
          </div>
          <div className="landing-b-feature-visual landing-b-drop-visual" aria-label="Tracer price-drop notification example">
            <div className="landing-b-feature-alert">
              <header className="landing-b-drop-header">
                <span className="landing-b-feature-alert-icon"><ArrowDown aria-hidden="true" size={18} /></span>
                <strong>Price drop detected</strong>
                <time>Just now</time>
              </header>
              <div className="landing-b-drop-product">
                <span className="landing-b-drop-product-icon"><img src={productEspressoMachine} alt="Cream and steel espresso machine" width={400} height={400} loading="lazy" decoding="async" /></span>
                <div><span>Currys</span><strong>Compact espresso machine</strong><p>Brushed steel · Cream</p></div>
              </div>
              <div className="landing-b-feature-price-row">
                <span><small>Previous price</small><s>£199.00</s></span>
                <ArrowRight aria-hidden="true" size={18} />
                <span><small>Now</small><strong>£169.00</strong></span>
              </div>
              <footer className="landing-b-drop-footer"><span><CheckCircle2 aria-hidden="true" size={13} />Still watching the price</span><em>£30 less</em></footer>
            </div>
          </div>
        </article>
        )}

        <article className="landing-b-editorial-feature">
          <div className="landing-b-editorial-copy">
            <h3>Go straight back to the shop.</h3>
            <p>Choose Open item in your Saved list to return to the original product page.</p>
          </div>
          <div className="landing-b-feature-visual landing-b-update-visual" aria-label="Opening a saved desk lamp at the shop">
            <div className="landing-b-update-card">
              <header>
                <span><Bookmark aria-hidden="true" size={20} /></span>
                <div><strong>Desk lamp</strong><p>John Lewis · £48.00</p></div>
                <time>Saved yesterday</time>
              </header>
              <div className="landing-b-update-detail">
                <span><ExternalLink aria-hidden="true" size={21} /></span>
                <div><strong>Open item</strong><p>View the lamp at John Lewis.</p></div>
                <ChevronRight aria-hidden="true" size={20} />
              </div>
            </div>
          </div>
        </article>

        <article className="landing-b-editorial-feature landing-b-editorial-feature-reversed">
          <div className="landing-b-editorial-copy">
            <h3>Group finds into collections.</h3>
            <p>Choose Organise on a saved item to add it to one or more collections. It stays in your Saved list, too.</p>
          </div>
          <div className="landing-b-feature-visual landing-b-monitor-visual" aria-label="Running trainers saved in two collections">
            <div className="landing-b-monitor-card">
              <div className="landing-b-monitor-product">
                <span className="landing-b-monitor-product-icon"><img src={productRunningTrainers} alt="Coral running trainers" width={400} height={400} loading="lazy" decoding="async" /></span>
                <div><strong>Everyday running trainers</strong><p>ASOS</p></div>
              </div>
              <dl>
                <div><dt><Folder aria-hidden="true" size={16} /> <span>Collection</span></dt><dd>Running</dd></div>
                <div><dt><Folder aria-hidden="true" size={16} /> <span>Collection</span></dt><dd>Weekend</dd></div>
              </dl>
              <footer><span><CheckCircle2 aria-hidden="true" size={15} /> In Saved</span><small>2 collections</small></footer>
            </div>
          </div>
        </article>
      </div>
      <div className="landing-after">
        <h3>Already bought it?</h3>
        <p>{monitoringOutage
          ? "Check the shop’s current price and policy yourself while purchase protection is paused."
          : "Choose to keep watching on a supported order confirmation page. If the price falls, check the shop’s policy."} Tracer does not submit claims or guarantee refunds.</p>
      </div>
    </section>
  );
}

function LandingHeader({ homeHref = "/" }: { homeHref?: string }) {
  const [floating, setFloating] = useState(false);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      // Hysteresis avoids flickering around the transition point.
      setFloating((previous) => window.scrollY > (previous ? 20 : 48));
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className="landing-header-space">
      <header className="site-header landing-header" data-floating={floating}>
        <a className="brand" href={withCampaign(homeHref)} aria-label="Tracer home">
        </a>
        <a className="header-cta" href={storeUrl} target="_blank" rel="noopener noreferrer" onClick={trackStoreClick}>
          <ChromeMark />
          Add to Chrome
          <ArrowRight aria-hidden="true" size={16} />
        </a>
      </header>
    </div>
  );
}

function ChromeMark() {
  return (
    <svg className="chrome-mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 0C8.21 0 4.831 1.757 2.632 4.501l3.953 6.848A5.454 5.454 0 0 1 12 6.545h10.691A12 12 0 0 0 12 0zM1.931 5.47A11.943 11.943 0 0 0 0 12c0 6.012 4.42 10.991 10.189 11.864l3.953-6.847a5.45 5.45 0 0 1-6.865-2.29zm13.342 2.166a5.446 5.446 0 0 1 1.45 7.09l.002.001h-.002l-5.344 9.257c.206.01.413.016.621.016 6.627 0 12-5.373 12-12 0-1.54-.29-3.011-.818-4.364zM12 16.364a4.364 4.364 0 1 1 0-8.728 4.364 4.364 0 0 1 0 8.728Z" fill="currentColor" />
    </svg>
  );
}

function Footer({ landingB = false }: { landingB?: boolean }) {
  return (
    <footer className="site-footer" id="faq">
      <div className="footer-clouds" aria-hidden="true"><span /><span /></div>
      <div className="footer-row">
        <a className="brand" href={withCampaign("/")} aria-label="Tracer home">
          {!landingB && <>
            <img className="brand-logo" src={tracerLogo} alt="" width={874} height={755} />
            <img className="brand-wordmark" src={tracerWordmark} alt="Tracer" width={1126} height={283} />
          </>}
        </a>
        <nav className="footer-links" aria-label="Footer navigation">
          <details className="footer-guide-menu">
            <summary>Guides <span className="footer-guide-chevron" aria-hidden="true" /></summary>
            <div className="footer-guide-submenu">
              <a href={withCampaign("/compare/")}>Compare delivered prices</a>
              <a href={withCampaign("/guides/compare-headphone-prices.html")}>Compare headphones</a>
              <a href={withCampaign("/guides/save-products-from-different-shops.html")}>Save across shops</a>
              <a href={withCampaign("/guides/google-universal-cart-uk.html")}>Universal Cart in the UK</a>
              <a href={withCampaign("/guides/carted-alternative-chrome.html")}>Carted alternative</a>
            </div>
          </details>
          <a href={withCampaign("/ar/")} lang="ar" hrefLang="ar">العربية</a>
          <a href={withCampaign("/contact")}>Contact</a>
          <a href={withCampaign("/privacy")}>Privacy</a>
          <a href={withCampaign("/terms")}>Terms</a>
        </nav>
      </div>
      <p className="footer-copyright">© 2026 Tracer. All rights reserved.</p>
      <div className="footer-giant-wordmark" aria-hidden="true"><span>Tracer</span></div>
    </footer>
  );
}

function SitePage({
  title,
  description,
  background = "sky",
  children,
}: {
  title: string;
  description: string;
  background?: "sky" | "plain";
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · Tracer`;
  }, [title]);

  return (
    <main className="site-page-shell landing-shell-b landing-b-subpage" data-background={background}>
      <LandingHeader homeHref="/" />
      <AvailabilityNotice />
      <div className="site-page-main">
        <header className="site-page-intro">
          <h1>{title}</h1>
          <p>{description}</p>
        </header>
        {children}
      </div>
      <Footer />
    </main>
  );
}

function ContactPage() {
  return (
    <SitePage
      title="Contact"
      description="Questions, feedback, or support requests? Get in touch and we’ll do our best to help."
      background="plain"
    >
      <section className="contact-card" aria-labelledby="contact-email-heading">
        <div>
          <p className="contact-label" id="contact-email-heading">Email</p>
          <a className="contact-address" href="mailto:osama.alnajar.26@gmail.com">
            osama.alnajar.26@gmail.com
          </a>
          <p>Tracer is currently in its early version, so email is the best way to get in touch.</p>
        </div>
        <a className="primary-button contact-button" href="mailto:osama.alnajar.26@gmail.com">
          Email us
          <ArrowRight aria-hidden="true" size={16} />
        </a>
      </section>
    </SitePage>
  );
}

function PrivacyPage() {
  return (
    <SitePage title="Privacy Policy" description="How Tracer handles product, purchase, and settings data." background="plain">
      <article className="policy-document">
        <PolicySection title="About this policy">
          <p>Last updated 29 December 2026. This policy explains how Tracer handles information when you visit this website or use the Tracer Chrome extension. Tracer is operated by the person or business identified on our <a href="/contact">Contact page</a> (“Tracer”, “we”, “us”).</p>
          <p>Where data-protection law applies, we act as the controller for the personal data described here. This policy reflects the current product and will be updated if that changes.</p>
        </PolicySection>

        <PolicySection title="Information the extension reads">
          <p>When the extension runs on a supported shopping or order page, it reads the page details needed for the feature you request. Depending on what the page exposes, this can include product name, retailer, URLs, product image, price, currency, quantity, purchase date, order reference, product identifier, or SKU.</p>
          <p>Tracer may also read the current price and availability from a public product page for an item being watched, using the API server. It does not read your email inbox, payment-card numbers, or passwords. It uses matching shopping and order pages to identify a product or purchase, rather than collecting unrelated browsing content.</p>
        </PolicySection>

        <PolicySection title="What is stored locally" emphasis>
          <p>Saved items are stored in Chrome extension storage on your device. This can include the item name, retailer, canonical product URL, saved price, image URL, product identifiers, save time, current price, last-check time, monitoring status, and notification state. The extension also stores settings such as whether monitoring and price-drop alerts are enabled, plus a local pseudonymous Tracer identifier used to associate protected purchases with the API.</p>
          <p>You can remove saved items, clear protected purchases, and turn monitoring or alerts off through the extension. Chrome controls extension storage and may remove it when you uninstall the extension.</p>
        </PolicySection>

        <PolicySection title="What is sent to the API">
          <p>When you choose to protect a purchase, the extension sends the captured purchase and product information needed to create and monitor that protection. New purchase detections are matched against your existing protections on your device. If a purchase you already protected exposes a corrected final order total, that total may be sent to update its existing record. Order-page query strings and fragments are removed before upload because they may contain access tokens. The API stores purchase records, product details, price observations, monitoring preferences, opportunities, and activity events so Tracer can show protected items and notify you about relevant price changes.</p>
          <p>Requests for watchlists and protected purchases include a random installation token that authenticates access to your protected purchases. The token stays in trusted extension storage; the API derives a pseudonymous identifier from it. Hosting and API logs may include your IP address, request path, time, response status, and diagnostic information used to operate and secure the service. Tracer does not request your precise location.</p>
          <p>If you opt in to background checks for saved items, the extension sends the API a watchlist containing each saved item’s name, retailer, public product URL, save time, original price when available, and optional product identifiers, along with whether monitoring is enabled. The API stores these details under your pseudonymous identifier and checks public product pages from its server. It stores the latest verified price, availability, check time, and monitoring status. The extension retrieves those results when it next syncs and can notify you of a price drop while Chrome is running. Price checks do not open product tabs on your device. Some retailers may block automated checks, in which case the last verified price is kept.</p>
        </PolicySection>

        <PolicySection title="Optional usage reports">
          <p>You can opt in separately to help us understand how people use Tracer. Each report contains the extension version, installation week (starting Monday in UTC) and one milestone. These milestones are joining the measurement programme, saving a first or second product, getting a verified price check and returning on days two to seven.</p>
          <p>Reports contain no persistent identifier, product details, browsing history or order data. Tracer keeps aggregate counts for 26 installation weeks. Older groups are cleared at the next write. These totals cannot be linked back to an individual for removal. Your IP address may be processed briefly to limit requests, and hosting logs may include connection details as described above. Disabling reports stops future submissions. Local milestone flags and dismissed prompts remain on your device until you uninstall the extension.</p>
        </PolicySection>

        <PolicySection title="Website and comparison calculator">
          <p>We use Vercel Web Analytics to count page visits and clicks through to the Chrome Web Store. Public campaign labels can travel with links between pages and to the Store, where Google supplies aggregate reports on visits and installations. The calculator works on your device. We do not send the amounts or budget you enter to Tracer or to analytics providers.</p>
        </PolicySection>

        <PolicySection title="How we use information">
          <ul>
            <li>To save products, protect purchases, check prices, and show monitoring results.</li>
            <li>To send browser notifications about relevant price drops when alerts are enabled.</li>
            <li>To connect a saved item to a protected purchase when details match.</li>
            <li>To secure, troubleshoot, maintain, and improve Tracer and prevent misuse.</li>
          </ul>
          <p>We do not sell Tracer data, build advertising profiles, or use it to provide personalised ads.</p>
        </PolicySection>

        <PolicySection title="Chrome Web Store Limited Use">
          <p>Tracer’s use of information received from Chrome APIs adheres to the <a href="https://developer.chrome.com/docs/webstore/program-policies/policies#limited-use">Chrome Web Store User Data Policy</a>, including the Limited Use requirements. We use extension data only to provide or improve Tracer’s stated shopping and price-monitoring features. We do not sell it, use it for advertising, or use it to determine creditworthiness or for lending.</p>
          <p>Transfers are limited to what is necessary to provide those features, comply with law, protect security, or complete a business transfer after obtaining your explicit prior consent. Human access to personal or sensitive extension data is restricted to cases where you consent to access specific data, access is necessary for security or legal purposes, or the data is aggregated and anonymised for internal operations.</p>
        </PolicySection>

        <PolicySection title="Lawful bases">
          <p>Where the UK GDPR or similar law applies, we generally process information because it is necessary to provide a feature you ask us to use, because we have a legitimate interest in operating and securing Tracer, or because you have given consent where consent is required.</p>
        </PolicySection>

        <PolicySection title="Retailers and service providers">
          <p>Tracer checks public product pages and information displayed by the retailer whose order page you use. Retailers remain responsible for their own sites and privacy practices. Vercel hosts the website and API, including scheduled monitoring. Chrome provides local extension storage and browser notifications.</p>
          <p>As of 29 December 2026, Neon Postgres stores the saved watchlists you sync, protected purchases, price history and related monitoring records. We have set up a Supabase Free database in London for a planned move. During the move, both providers may temporarily hold copies of these records and any aggregate usage counts while we verify the transfer and test recovery. The move does not change what the extension collects or how we use it.</p>
          <p>These providers may process information needed to operate their services. We do not sell personal information or share it for advertising. We may disclose information when required by law or for security. Any business transfer of extension user data requires your explicit prior consent.</p>
        </PolicySection>

        <PolicySection title="International transfers and security">
          <p>Service providers may process information outside the UK or European Economic Area. Where applicable, we will use a lawful transfer mechanism and appropriate safeguards. Tracer uses HTTPS for network requests and access controls in the API, but no browser or internet service can guarantee absolute security.</p>
        </PolicySection>

        <PolicySection title="Retention and deletion">
          <p>Local saved-item and settings data remains until you remove it, clear it through the extension, uninstall the extension, or it is overwritten by Chrome. Removing a saved item removes its server watch on the next successful sync. Turning off saved-item checks requests removal of server watches when the device can reach the API. Protected purchases are managed separately. If the extension stops syncing, saved watches stop being checked after 30 days and are deleted after 45 days. Protected-purchase records, observations, and related activity remain in the API while needed to provide monitoring and maintain service records. Deleting a protected purchase removes it and its related opportunities and activity, subject to backups, security records, legal obligations, and technical limits.</p>
          <p>Server logs and operational records are kept only as long as reasonably necessary for security, reliability, and legal purposes.</p>
        </PolicySection>

        <PolicySection title="Your rights">
          <p>Depending on where you live and the applicable law, you may have rights to access, correct, delete, restrict, or object to processing of your personal data, and to receive portable data. You may also complain to your local data-protection authority. To make a request, use our <a href="/contact">Contact page</a>; we may need enough information to verify and locate the relevant data.</p>
        </PolicySection>

        <PolicySection title="Changes to this policy">
          <p>We may update this policy as Tracer evolves. The latest version and update date will be published on this page.</p>
        </PolicySection>

        <PolicySection title="Contact">
          <p>For privacy questions and requests, visit our <a href="/contact">Contact page</a>.</p>
        </PolicySection>
      </article>
    </SitePage>
  );
}

function TermsPage() {
  return (
    <SitePage title="Terms of Service" description="The terms that apply when you use Tracer." background="plain">
      <article className="policy-document">
        <PolicySection title="Agreement">
          <p>Last updated 22 September 2026. By visiting the Tracer website or installing or using the extension, you agree to these terms. If you do not agree, do not use Tracer.</p>
        </PolicySection>

        <PolicySection title="What Tracer does">
          <p>Tracer lets you save products from shopping sites, protect selected purchases after checkout, monitor available product prices, and receive alerts about relevant price changes or purchase opportunities. The extension reads information shown on supported shopping and order pages and may check public product pages in the background for saved or protected items.</p>
          <p>Tracer does not buy products, submit retailer claims, change retailer orders, guarantee refunds, or act as your agent. Any action with a retailer is your responsibility.</p>
        </PolicySection>

        <PolicySection title="Your data and access">
          <p>The current version does not require a user account or email sign-in. The extension uses a local pseudonymous identifier to associate protected purchases with the API. You are responsible for keeping access to your browser and extension profile secure and for checking captured information before protecting a purchase.</p>
        </PolicySection>

        <PolicySection title="Acceptable use">
          <p>You must use Tracer lawfully and must not misuse, probe, disrupt, overload, reverse engineer, or attempt to gain unauthorised access to Tracer, its API, or another user’s data. You must not use automated requests or captured information to violate a retailer’s terms, access controls, or applicable law.</p>
        </PolicySection>

        <PolicySection title="Accuracy and retailer limitations" emphasis>
          <p>Tracer depends on retailer pages, public information, network access, page structure, and monitoring rules that can change without notice. Prices, availability, images, order details, dates, and policy information may be missing, delayed, incorrect, or unavailable. Monitoring may fail or pause, and a notification is not proof that a refund, price adjustment, or other retailer remedy is available.</p>
          <p>Always verify current details and the retailer’s terms before making a purchase, contacting a retailer, or relying on an alert.</p>
        </PolicySection>

        <PolicySection title="Third-party sites and services">
          <p>Tracer links to or reads third-party retailer sites but does not control them. Your use of those sites is governed by their terms and privacy notices. Tracer is not responsible for their content, availability, security, prices, policies, or decisions.</p>
        </PolicySection>

        <PolicySection title="Intellectual property">
          <p>Tracer, its name, logo, software, website, design, and original content belong to Tracer or its licensors. We grant you a limited, revocable, non-transferable licence to use the extension and website for their intended purpose. Retailer names, product images, and other third-party material remain owned by their respective owners.</p>
        </PolicySection>

        <PolicySection title="Availability and changes">
          <p>Tracer is provided on an “as available” basis. We may update, modify, suspend, or discontinue the website, extension, monitoring coverage, or any feature, including to maintain security or comply with law. We do not promise uninterrupted or error-free service. We will not reduce your rights under mandatory consumer law.</p>
        </PolicySection>

        <PolicySection title="Disclaimers and liability">
          <p>To the extent permitted by law, Tracer is not responsible for indirect or consequential loss, missed savings, retailer decisions, unavailable pages, or information you choose to rely on. Nothing in these terms excludes or limits liability that cannot legally be excluded, including liability for fraud or for death or personal injury caused by negligence. If Tracer is supplied to a consumer, your statutory consumer rights remain unaffected.</p>
        </PolicySection>

        <PolicySection title="Suspension and termination">
          <p>We may suspend or terminate access where reasonably necessary to protect the service, investigate misuse, comply with law, or respond to a security risk. You can stop using Tracer and uninstall the extension at any time. Ending use does not remove data automatically; use the available deletion controls or contact us.</p>
        </PolicySection>

        <PolicySection title="Changes to these terms">
          <p>We may update these terms as Tracer changes. We will publish the latest version and update the date above. If a change materially affects your rights, we will take reasonable steps to draw it to your attention.</p>
        </PolicySection>

      </article>
    </SitePage>
  );
}

function PolicySection({
  title,
  emphasis = false,
  children,
}: {
  title: string;
  emphasis?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="policy-section" data-emphasis={emphasis}>
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}
