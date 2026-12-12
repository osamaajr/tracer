# Off-device saved price monitoring

## Design

1. The extension keeps the Saved list and collections in Chrome storage. It sends a minimal watch list (item ID, name, retailer, public product URL, optional SKU, original price) to the authenticated Tracer API after changes and when Chrome starts or its six-hour alarm runs. It does not open, navigate, or keep product tabs for price checks.
2. The API stores that watch list in the existing PostgreSQL state. A Vercel Schedule wakes every 15 minutes, even if Chrome is closed. Each run atomically claims up to six oldest due watches before fetching, with at most six concurrent requests. A watch is due at most once every 24 hours after its last attempt. Repeating runs work through the whole queue; there is no 24-item daily ceiling.
3. The API first requests the public product page directly. If it is blocked or lacks an extractable price, a short-lived headless Chromium instance on the API server renders the page and applies the same extractor. It uses no customer browser tabs or cookies. Tracer requires a matching URL, product identity, currency, valid positive price and a sane drop before storing an observation.
4. On the next extension sync, verified prices enter the existing Saved item comparison and notification path. A browser notification can only appear while Chrome is running; the server's price observation persists while it is closed. Repeated syncs do not duplicate the same alert.

## Deploy

- In the **API Vercel project** (Root Directory `apps/api`), keep the existing `DATABASE_URL` and `CRON_SECRET` settings. `ZYTE_API_KEY` is no longer needed. The production build includes `@sparticuz/chromium` for the server-side browser. Locally, set `TRACER_CHROME_EXECUTABLE_PATH` if Chrome is not installed at the default macOS path.
- Deploy the API before distributing the updated extension. Verify `GET /health`, then upload the new extension package only after the API accepts saved-watchlist sync. Vercel Schedules retain the protected-purchase run at 06:00 UTC and wake the saved-watch worker every 15 minutes. Confirm both appear in the API project's Schedules dashboard. `CRON_SECRET` continues to authenticate their GET routes.
- Saved products already in the extension are uploaded on the next startup, list open, or alarm after it updates. Removing an item deletes its API watch on the next successful sync. Watches stop being checked after 30 days without a sync and are deleted after 45 days, including after an uninstall. The extension retains local Saved and collection data if the API is unavailable.
- The local Collections Preview uses `https://api.tracercart.com`; it needs the deployed API and its own installation token. Rebuild and reload the preview after the API deploy.

## Limits and safety

This watches **public product pages across stores**, not a fixed retailer list. A self-hosted browser cannot guarantee a readable price on every site: retailer bot blocks, login-only pages, CAPTCHAs, unavailable variants, and ambiguous prices remain `unavailable`. Tracer never invents a price or alert. Vercel Schedules wake every 15 minutes with timing jitter. At six claims per run, the worker can attempt about 576 items per day if every run succeeds; larger backlogs need more worker capacity to maintain a daily check for every item. Browser launches and page navigation have bounded timeouts. Failed checks leave the last verified price intact and are retried no sooner than the next 24-hour eligibility window. The site privacy policy and Chrome Web Store disclosures must match the new server-side saved-watch processing before publication.

## Verification and launch gate

The API tests and production build pass locally. The live test product at `https://scrapeme.live/shop/Bulbasaur/` yielded £63.00 through both the direct and rendered paths. The sampled H&M product supplied for testing returned HTTP 403 through both paths from this machine; it remains `unavailable`, and no price drop is inferred. A different retailer's product URL redirected to its home page and was rejected as a different product. These are environment-specific observations, not a guarantee of production coverage. Run the same checks from the deployed API region and monitor real failure rates before publishing the extension. Do not promise coverage for every store until blocked sites have a verified, compliant data source.
