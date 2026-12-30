# Background checks for saved items

## Consent and sync

The English extension keeps Saved and Collections in Chrome. **Keep saved items on this device** leaves product details on the device. **Allow background checks** authorizes a watchlist for current and future saved products. This choice is separate from optional usage reports and price drop notifications.

The extension sends `PUT /api/saved-watchlist` under the installation identity. Each watch contains the saved item ID, product name, retailer name and ID, public product URL, save time and any available saved price, SKU and product ID. Collection names, memberships, images and calculator values are omitted. Sync can run on startup, list changes, opening Saved and a six-hour extension alarm. It does not open product tabs.

Removing an item updates the server list on the next successful sync. Turning off checks requests an empty server list, leaving the local items intact. A pending opt-out is retried if the API cannot confirm removal. Without a sync, watches become ineligible after 30 days and are removed by a subsequent cleanup cycle after 45 days.

## Scheduled checks

- The API project's [Vercel schedule](../apps/api/vercel.json) requests `GET /api/cron/saved` every 15 minutes, authenticated with `CRON_SECRET`. The schedule can run while Chrome is closed. Other deployments may use the saved-watch scheduler or worker. Vercel disables the in-process scheduler.
- Each [cycle](../apps/api/src/savedWatchMonitor.ts) atomically claims up to six of the oldest due watches. A watch is due at least 24 hours after its last attempt. At full capacity this allows 576 attempts per day across all installations. Delays, failed runs and backlogs can extend the wait for a particular item.
- The server requests the public listing and can render it in a short-lived server-side Chromium process when needed. It uses no shopper cookies or open tabs. Checks can fail on login-only pages, blocked requests, redirects to other products, ambiguous prices or unavailable variants.
- Results require a matching product and currency, a valid positive price and a plausible change. The first reliable price establishes the baseline when none was saved. A failed check preserves earlier verified values. Sold-out items do not generate drop notifications.
- The extension applies matching results on a later sync. Chrome must be running and alerts enabled to display a notification. Repeated syncs should not duplicate an alert for the same drop.

## Verification

Run the [repository quality checks](../README.md#quality-checks). Exercise a verified drop, duplicate sync, unavailable response and out-of-stock item using fixtures. In a local environment, `TRACER_CHROME_EXECUTABLE_PATH` can specify the Chromium executable for rendering. The production API build includes `@sparticuz/chromium`.

Before a release, follow the [deployment and recovery guide](production-deployment.md). Check service health, a consented test sync, a real saved-watch cycle and the next authenticated schedule result. Confirm removing the test item clears its server watch on the next sync. Check the privacy page and Store disclosures against actual processing. One successful product check cannot establish coverage for every retailer.
