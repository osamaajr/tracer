# Tracer architecture

Updated 30 December 2026. Tracer uses TypeScript across npm workspaces. The [product specification](product-spec.md) describes the English customer experience.

## Where data lives

| Surface | Responsibility |
| --- | --- |
| Manifest V3 extension | The popup initiates product capture. The service worker owns local storage, extension alarms, opted-in sync and Chrome notifications. |
| Chrome profile | `chrome.storage.local` holds `tracerWatchlistV1`, `tracerCollectionsV1`, installation identity and the saved-sync choice. Collections stay local. Settings can include notification and monitoring preferences. |
| Website | Vite and React serve the landing page, contact page and policies. Static guides and the calculator share campaign handling. Calculator amounts stay in the browser. |
| Fastify API | Authenticates installation requests, validates synced watches and returns current results. Only saved watches enter the scheduled monitoring cycle. |
| Persistence | Development defaults to a file. Production stores application state atomically in one PostgreSQL JSONB row. Optional aggregate usage counts live in a separate table. The normalized schema in `packages/db` does not drive this store. |

## Saving and organising

The popup requests a scan of the active product page. Shared extraction rules evaluate product identity, retailer, canonical URL and available offer metadata. Missing optional fields stay empty. Unsafe URLs, unrelated routes and ambiguous listings fail validation. A valid product is saved on the device through the [watchlist repository](../apps/extension/src/watchlistRepository.ts). The repository serializes writes, deduplicates listings and keeps [collection memberships](../apps/extension/src/collections.ts) consistent.

## Optional background checks

1. The installation must allow background checks before transmitting its saved list. A randomly generated installation token authenticates the request. Treat the token as a bearer credential. The API derives a pseudonymous user key.
2. The extension sends a projection of the saved list to `PUT /api/saved-watchlist`. Collection names, memberships, full page HTML and calculator inputs are excluded.
3. The [saved-watch cycle](../apps/api/src/savedWatchMonitor.ts) claims due watches, checks public product pages and stores results only for matching items. Failed verification preserves the last reliable price.
4. The extension retrieves results on sync. Local alert logic checks preferences, availability and duplicate notifications before notifying. Local saves and collections remain available during API interruptions.
5. A removal is reflected on the server on successful sync. Disabling saved checks requests deletion of the server watches. Pending removal survives connection failures.

Vercel runs the authenticated saved-watch schedule. The in-process scheduler is disabled there. Where enabled elsewhere, the scheduler and standalone worker also process saved watches only. See [off-device monitoring](off-device-saved-monitoring.md) for capacity and timing.

## Retired data

Old installation records can include previous purchases, observations and related activity. Their retention supports authenticated historical access and user-requested deletion. No new purchase creation, price jobs or notifications belong in the active product. A legacy website dashboard link drops its query before analytics and returns home. Preserve historical data through upgrades and [database transfers](production-deployment.md#database-migration).

## Deployment boundaries

Vercel builds the website and API independently. Database credentials belong only to the Production API. Use synthetic development records and keep credentials, personal links and private logs out of fixtures. The extension is packaged and reviewed separately in the Chrome Web Store. Follow the [release checklist](production-deployment.md#extension-update-checklist).
