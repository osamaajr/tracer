# Tracer

Save products from different shops in one Chrome wishlist. Group them into **Collections**, reopen the original listings and compare prices before buying. Optional background checks can alert you when a saved price falls.

[Website](https://www.tracercart.com/) · [Compare delivered prices](https://www.tracercart.com/compare/) · [Chrome Web Store](https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm) · [Privacy](https://www.tracercart.com/privacy)

This README describes the current source. The Store package follows a [separate release process](docs/production-deployment.md#extension-update-checklist). An installed copy may differ until it updates.

## What a shopper can do

1. Open a supported product page in desktop Chrome. Open Tracer, check the detected product and choose **Save to Tracer**.
2. Find it in **Saved**. Use **Organise** to add it to one or more collections. Deleting a collection leaves the items in Saved.
3. Use **Open item** to return to the exact listing. The [calculator](https://www.tracercart.com/compare/) compares two prices including delivery, with an optional budget. It runs on the device and works without an extension.
4. Choose **Keep saved items on this device** or **Allow background checks**. Change this choice in Settings. Collections stay in Chrome either way.

Saved items belong to one Chrome profile. The API receives watch details for optional background monitoring. It does not provide an account, backup of collections or cross-device recovery. Keep the same extension installed to retain local data.

## Availability and database transition

**30 December 2026.** Local saving, collections and the calculator work independently of the database. Background sync, checks and alerts are interrupted. Neon remains the source of customer data. Email activation is complete, with the free quota reset expected at 00:00 UTC on 1 January 2027. Recheck actual database access before transferring any records.

Supabase Free in London is provisioned as the destination. Keep the existing source configuration until the [migration checks](docs/production-deployment.md#database-migration) pass. The target uses `TRACER_DATABASE_PROVIDER=supabase` and the prefixed integration variable `TRACER_DB_POSTGRES_URL` only in the API project's Production environment. Keep database credentials out of Git, the website, the extension and previews.

## Run locally

Use Node.js 24, npm 11 and desktop Chrome. The default development API uses a file-backed store and needs no database credentials. Start with a clean shell. A configured `DATABASE_URL` selects PostgreSQL. Never point a development build at production data.

```bash
git clone https://github.com/osamaajr/tracer.git
cd tracer
npm ci
npm run dev
```

The web app runs at [localhost:5173](http://localhost:5173) and the API at [localhost:4000](http://localhost:4000/health). The default data file is `.tracer-data/dev-store.json` relative to the API's working directory. The root `.env.example` documents shell settings.

Build the unpacked extension in another terminal at the repository root.

```bash
npm run build -w @tracer/extension
```

In `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select `apps/extension/dist`. Rebuild and use **Reload** on the same card for updates. An unpacked copy has separate storage from the Store version. Uninstalling can delete its data.

Try [the Saved and Collections checks](docs/universal-watchlist.md#local-verification) first. Use a dedicated test profile and public product URLs. Keep the local API running to test opt-in monitoring.

## Price checks

| What you see | What it means |
| --- | --- |
| Saved price | The price captured when saving, if reliable. A missing price does not prevent a save. |
| Watching for price drops | Monitoring is enabled for a watch. Stock may still be unknown. |
| Out of stock | The shop supplied explicit sold-out evidence. Drop alerts are suppressed. |
| Unable to check price | A fresh price could not be verified. The previous verified price is retained when available. |

Some shops require sign-in, block requests or show several possible prices. Confirm the item, variant and full delivered cost at the shop. The [monitoring guide](docs/off-device-saved-monitoring.md) explains scheduling, stale results and alert delivery.

## Code map

| Area | Start here |
| --- | --- |
| Product capture and validation | [Core](packages/core/src), [extension scanner](apps/extension/src/watchlistCapture.ts) |
| Local Saved list and Collections | [Repository](apps/extension/src/watchlistRepository.ts), [collection controls](apps/extension/src/collectionsView.ts) |
| Optional sync and alerts | [Extension worker](apps/extension/src/background.ts), [API watch cycle](apps/api/src/savedWatchMonitor.ts) |
| Fastify endpoints and persistence | [Routes](apps/api/src/tracerServer.ts), [repositories](apps/api/src/repositories), [Drizzle schema](packages/db) |
| English website and calculator | [React landing page](apps/web/src/App.tsx), [calculator](apps/web/public/compare/index.html), [analytics](apps/web/src/acquisition.ts) |
| Product and operations | [Specification](docs/product-spec.md), [architecture](docs/architecture.md), [deployment and recovery](docs/production-deployment.md) |

The website and API deploy from `main` as separate Vercel projects. Current data storage uses a transactional JSONB row and a separate aggregate table. The normalized Drizzle schema is outside the active migration. Retired features can still have historical records. Preserve those records during upgrades and recovery.

## Quality checks

```bash
npm run typecheck
npm test
node --test apps/web/tests/initial-document.node.mjs
npm run lint
npm run build
```

Use fixtures for extraction, price changes, stock status and notification tests. In issue reports include the extension version, public product URL and expected result. Remove private URLs, installation identifiers and personal details.
