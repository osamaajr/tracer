# Tracer

**Save a product now. Know when its price falls. Protect a purchase after checkout.**

Tracer is a Chrome extension and companion web app for tracking products across public online stores. Shoppers can save a product before buying it, see price changes in their Saved list, and protect a completed purchase. For protected purchases, Tracer checks later prices and surfaces a claim opportunity only when a verified retailer policy supports one.

This repository includes the extension, a React landing page, a Fastify API, shared TypeScript domain logic, deterministic monitoring fixtures, and a PostgreSQL schema. Local development uses a file store; the production API uses transactional PostgreSQL storage.

**Explore Tracer:** [Website](https://www.tracercart.com/) · [Chrome Web Store](https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm) · [Privacy policy](https://www.tracercart.com/privacy)

## At a glance

| | |
| --- | --- |
| **Product** | Chrome Manifest V3 extension, landing page, and purchase dashboard |
| **Stack** | TypeScript, React, Vite, Fastify, Vitest, Drizzle schema |
| **Focus** | Product extraction, price monitoring, safe URL handling, and policy-aware opportunities |
| **Storage** | Chrome keeps the Saved list. The API stores synced watches and protected purchases in a local file during development or PostgreSQL in production. |

## What it does

- **Save before checkout.** Open Tracer on a supported product page to save its name, retailer, URL, optional image, and price. Saved items remain in the browser profile.
- **Watch for price drops.** The extension checks saved product prices and shows the current price, amount saved, and a notification when it detects a meaningful drop.
- **Protect after checkout.** On a supported order confirmation page, Tracer extracts structured purchase details locally and asks the shopper to confirm protection.
- **Separate tracking from claims.** A lower price is shown as a price drop; a refund or price-match opportunity appears only when a verified retailer policy and its eligibility window support it. John Lewis is the first policy adapter.
- **Handle uncertain pages conservatively.** Tracer rejects unsafe or ambiguous product URLs and does not invent prices or purchase details when a page lacks reliable evidence.

```mermaid
flowchart LR
  A[Product page] --> B[Save to Tracer]
  B --> C[Saved list]
  C --> D[Price check]
  D --> E[Price drop alert]
  F[Order confirmation] --> G[Protect purchase]
  G --> H[Purchase monitoring]
  H --> I{Verified retailer policy?}
  I -->|Yes, eligible| J[Claim opportunity]
  I -->|No| K[Price tracking only]
```

### Where each flow runs

| Flow | Source of truth | Price checks | Result |
| --- | --- | --- | --- |
| Saved products | Chrome extension storage in one browser profile | The API checks public product pages for synced watches | Verified prices and price-drop alerts appear in the extension after sync |
| Protected purchases | API-backed PostgreSQL in production | API monitoring, with an immediate check available from the extension | Purchase history and, when a verified policy applies, a claim opportunity |

Saving a product does not upload it as a protected purchase. The shopper confirms protection separately after checkout.

## Engineering highlights

**Shared rules across runtimes.** `packages/core` contains money and product models, extraction, URL validation, monitoring decisions, and policy evaluation. The extension and API use these rules rather than duplicating business logic.

**Evidence-based capture.** Retailer-specific adapters run first. Generic extraction falls back to schema.org order/product data and clear page signals. Product identity and same-store URLs are checked before data is saved or fetched.

**Two distinct customer states.** Chrome keeps saved products locally and syncs the details needed for background monitoring. Shoppers confirm purchase protection separately after checkout. A saved price drop never becomes a claim opportunity by itself.

**Deterministic monitoring.** HTML fixtures exercise a purchase at its paid price and after a price drop. The same monitoring use case also supports live public product-page checks; fixtures make the core behavior reproducible without relying on a retailer site staying unchanged.

## Repository map

| Path | Responsibility |
| --- | --- |
| [`apps/extension`](apps/extension) | Popup, content scripts, saved-item monitor, notifications, and Chrome storage |
| [`apps/web`](apps/web) | React landing page and dashboard UI |
| [`apps/api`](apps/api) | Fastify endpoints, monitoring scheduler, and development/production repositories |
| [`packages/core`](packages/core) | Domain models, extraction, matching, policy, and monitoring use cases |
| [`packages/db`](packages/db) | Drizzle PostgreSQL schema and initial migration |
| [`docs`](docs) | Architecture and deeper monitoring notes |

### Code tour

| If you are changing… | Start here |
| --- | --- |
| Product or order extraction | [`packages/core/src/retailers`](packages/core/src/retailers) and the core fixture tests |
| Price-drop and policy decisions | [`packages/core/src/useCases/monitorPrices.ts`](packages/core/src/useCases/monitorPrices.ts) and [`packages/core/src/policies/evaluateOpportunity.ts`](packages/core/src/policies/evaluateOpportunity.ts) |
| Saved-item monitoring | [`apps/extension/src/savedItemMonitor.ts`](apps/extension/src/savedItemMonitor.ts) and the extension tests |
| HTTP endpoints or persistence | [`apps/api/src/tracerServer.ts`](apps/api/src/tracerServer.ts) and [`apps/api/src/repositories`](apps/api/src/repositories) |
| Landing page or dashboard | [`apps/web/src/App.tsx`](apps/web/src/App.tsx) and [`apps/web/src/landing-b.css`](apps/web/src/landing-b.css) |

Shared business rules belong in `packages/core` so the browser and server use the same decisions. Add a focused fixture or test when changing extraction or monitoring behavior.

## Live deployment

| Component | Deployment | Update path |
| --- | --- | --- |
| Website | [www.tracercart.com](https://www.tracercart.com/) on Vercel | A commit to `main` builds `apps/web`; Vercel Analytics measures website visits |
| API | `api.tracercart.com` on a separate Vercel project | A commit to `main` builds `apps/api`. The API stores synced watches, protected purchases and monitoring history in PostgreSQL. |
| Extension | [Chrome Web Store](https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm) | A customer build is packaged, uploaded, reviewed, and published separately |

**Database transition, 29 December 2026.** Customer data is on Neon Postgres. We have provisioned Supabase Free in London as the migration destination. The switch is pending. Keep the legacy `DATABASE_URL` active until the [migration checks](docs/production-deployment.md#database-migration) pass. The target uses `TRACER_DATABASE_PROVIDER=supabase` and the prefixed Vercel integration variable `TRACER_DB_POSTGRES_URL` in the API project's Production environment only. Keep connection strings out of the website, extension and previews.

The website, API, and extension share source code but have independent release steps. See the [production deployment guide](docs/production-deployment.md) for configuration, recovery and release checks.

## Run locally

For the published extension, install [Tracer from the Chrome Web Store](https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm). The steps below are for developing an unpacked copy.

### Requirements

- Node.js 24 or 26 and npm 11+
- Google Chrome for the unpacked extension
- PostgreSQL only if you want to inspect or apply the included database migration; the local app uses a file-backed store

```bash
git clone https://github.com/osamaajr/tracer.git
cd tracer
npm install
npm run dev
```

No `.env` file is needed for the default local setup. The scripts do not automatically load the root `.env` file; `.env.example` is a reference for variables to set in your shell or hosting environment when you need a different configuration. In particular, setting `DATABASE_URL` switches the API from its file store to PostgreSQL.

The API runs at `http://localhost:4000` and the web app at `http://localhost:5173`. The development store is `.tracer-data/dev-store.json` by default.

To load the extension:

```bash
npm run build -w @tracer/extension
```

Then open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked** with `apps/extension/dist`. Use **Reload** on the Tracer card after rebuilding. Keep `npm run dev` running for purchase protection and API-backed features.

Each extension ID has its own saved data. A separately installed local preview does not automatically inherit items from the Chrome Web Store copy. Keep the unpacked folder at the same path and use **Reload** after rebuilding to preserve that copy’s saved items. Removing the extension deletes its local data.

### Try the customer flow

1. Open a public HTTPS product page with reliable product metadata, then click the Tracer toolbar icon and choose **Save to Tracer**.
2. Open **Your items → Saved** to see the saved product and its monitoring state.
3. For a repeatable purchase demo, open `http://127.0.0.1:5173/tracer-demo-order.html`, click Tracer, and choose **Protect this purchase**.
4. Run the paid and dropped fixture flow described in [`docs/v1-monitoring-workflow.md`](docs/v1-monitoring-workflow.md) to see a protected purchase move from watching to price dropped.

The local web server also serves development-only order and extension-state previews. They are excluded from production web builds.

### Understanding saved-item status

| Status | Meaning |
| --- | --- |
| Watching for price drops | The item is being monitored; this label alone does not guarantee live stock availability |
| Out of stock | The retailer supplied explicit sold-out evidence; price-drop alerts are suppressed while the item remains sold out |
| Unable to check price | A fresh price could not be verified; the last successful price is retained and labelled as last checked |

Missing stock data or a failed request does not prove that a sold-out item is back in stock. Tracer requires positive in-stock evidence before restoring its normal price-drop monitoring state. Checks run periodically, so retailer stock changes may not appear immediately.

### Understanding purchase prices

| Value or state | Meaning |
| --- | --- |
| Item price | The price of the purchased product, kept separately from the full order charge |
| Order total paid | The final receipt total, including delivery and fees after discounts; an explanatory VAT amount is not the order total |
| Checking | Tracer is requesting a fresh price from the store |
| Unable to check | Tracer could not verify a current price; this does not establish that the price has changed |

When reporting an incorrect price, include the public product URL, extension version, the value shown, and the expected item price and order total separately. Remove personal details and private order links from screenshots or public issues. The [receipt-total investigation](docs/receipt-total-and-confirmation-fix-2026-10-10.md) explains the VAT-note regression and its coverage.

## Quality checks

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

Tests cover extraction, saved-item behavior, monitoring decisions, policy evaluation, and API routes using local fixtures.

## Current scope

- Product and order capture work best on public HTTPS pages with clear structured data or unambiguous page content. Private, heavily scripted, or bot-protected pages may not provide a checkable price.
- The Saved list belongs to one Chrome profile. Synced watches and protected purchases use a random installation token. Account sync and recovery are unavailable.
- Production purchase persistence uses a transactional PostgreSQL JSONB state row. The normalized schema is not yet used by the API.
- John Lewis is the first verified policy adapter. Other stores can be tracked without implying a refund is available.
- Chrome Web Store releases go through a separate upload and review process. Pushing code to GitHub does not update the installed extension; see the [extension update checklist](docs/production-deployment.md#extension-update-checklist).

For implementation detail, see [`docs/architecture.md`](docs/architecture.md), [`docs/universal-watchlist.md`](docs/universal-watchlist.md), and [`docs/v1-monitoring-workflow.md`](docs/v1-monitoring-workflow.md).

For the API hosting, domain, and customer extension release steps, see [`docs/production-deployment.md`](docs/production-deployment.md).
