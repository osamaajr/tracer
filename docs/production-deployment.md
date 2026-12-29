# Production deployment and recovery

**Database status on 29 December 2026.** Neon Postgres holds customer data. Supabase Free in London is provisioned for a planned migration. Neon remains the configured source. The transfer, traffic switch and retirement of Neon each require separate verification.

## Architecture

| Component | Production setup |
| --- | --- |
| Website | Vercel project `tracer`, root `apps/web`, branch `main`, serving `www.tracercart.com` |
| API | Separate Vercel project, root `apps/api`, branch `main`, Node 24, London region `lhr1`, serving `api.tracercart.com` |
| Monitoring | Authenticated GET schedules in [vercel.json](../apps/api/vercel.json) for `/api/cron/monitor` daily at 06:00 UTC and `/api/cron/saved` every 15 minutes |
| Extension | Separate Chrome Web Store release. Chrome holds the Saved list and collections. The API receives the watch details needed for background checks and separately confirmed protected purchases. |

The API derives a user key from a random installation token sent over HTTPS. Treat the token as a bearer credential. Losing extension storage loses access to that installation's protected purchases. There is no account recovery or cross-device sync.

The API stores watches, purchases, preferences and monitoring history together in one transactional JSONB row. Optional aggregate milestone counts have a separate table. The normalized schema in `packages/db` is outside this migration. The Vercel entry point `apps/api/index.js` imports the bundled `dist/server.cjs`. The in-process scheduler is disabled on Vercel. Other deployments and standalone workers may run it independently.

Keep both existing Vercel projects, domain assignments and TLS certificates in place. The API uses the Fastify preset and `npm install --include=dev`. Run `npm run build -w @tracer/api` before publication. Check both schedules in the API project after a release. Local development defaults to the file store and a 12-hour purchase monitoring interval.

## Production configuration

Set these only in the **API project's Production environment**. Keep credentials out of Git, command arguments, logs, websites, extension builds, preview deployments and all `VITE_` variables. Confirm the Vercel integration's project and environment scope before transferring records. Use synthetic data for development.

| Setting | Purpose |
| --- | --- |
| `TRACER_DATABASE_PROVIDER` unset or `neon` | Use the existing `DATABASE_URL` for Neon. Keep it available for recovery during the transition. |
| `TRACER_DATABASE_PROVIDER=supabase` | Select the private `tracer` schema through `TRACER_DB_POSTGRES_URL`, the PostgreSQL connection URI supplied by the prefixed Vercel integration. Verify the London project identity and TLS configuration. An absent or invalid target URI or unknown provider must stop startup. |
| `TRACER_MAINTENANCE=1` | Deploy a frozen API. It returns HTTP 503 with `{"error":"maintenance"}`, `Retry-After: 300` and `Cache-Control: private, no-store` on every route, including health and reports. The worker and scheduler stop starting new cycles. Unset or set to `0` and redeploy to resume. |
| `CRON_SECRET` | Keep the existing random secret for both schedules. Verify authenticated runs without printing the header. |
| `TRACER_MONITOR_TOKEN` | Optional, separate secret for the aggregate growth report. Keep it distinct from the cron secret. |

Environment changes take effect in a new deployment. Existing deployments retain their earlier settings. Confirm the active deployment and restart any separate workers after each change. The database provider setting selects one writer. It never copies records or reconciles two databases.

## Database migration

Use the [staged transfer guide](../scripts/db-transfer/README.md) for the operator-only variables, archive format, commands and stop conditions. The transfer tool uses separate source and target connections. Keep the backup and recovery key in separate protected locations outside the checkout.

1. **Prepare.** Publish the transition disclosure on [the privacy page](https://www.tracercart.com/privacy). Check available storage, connection capacity and transfer quota on both sides. Run the transfer tool's read-only `inspect` on Neon. A blocked or incomplete source requires recovery before proceeding. Keep local saving available and leave the website's outage notice visible during an interruption.
2. **Freeze.** Keep Neon selected. Deploy the maintenance gate and confirm the exact maintenance response on `/health` and a normal read route. A quota-related 503 does not confirm a freeze. Stop independent workers and scheduled jobs, block access to older deployments and stop other writers. Drain in-flight requests and verify no writes can reach either database except the controlled migration. The transfer tool's acknowledgement flag alone cannot enforce this.
3. **Back up.** From the frozen source, run `export` to a new encrypted archive, then `check` with the recovery key. Preserve a durable copy. This archive covers Tracer's state and any growth rows. Inventory other database objects separately. Stop on unexpected records, missing access, unreadable backups or schema differences.
4. **Copy and verify.** Use `copy` against an isolated, empty target before starting the application there. The optional `prepare` stage creates empty tables only. Run `verify` independently after commit. Confirm the complete canonical state and ordered aggregate rows match the authenticated archive and the frozen source. Verify `tracer.tracer_state` and `tracer.tracer_growth_counts` have row-level security enabled, are outside exposed API schemas and are inaccessible to public and client roles. Keep both sides frozen if any check fails.
5. **Stage the destination.** Select `supabase` with maintenance still enabled and redeploy. Confirm the production API received the correct prefixed variable by name without displaying its value. Recheck the maintenance response. The frozen endpoint never connects to storage. Use independent read-only verification for the target and confirm the API role can access the private schema. Keep Neon protected against writes.
6. **Switch traffic.** Keep schedules and external traffic paused while bringing up the target-backed API with maintenance disabled in a controlled deployment. Check `/health` for HTTP 200 and `{"ok":true,"service":"tracer-api"}`. Check authenticated reads with a dedicated test installation. If traffic cannot be isolated, treat removal of maintenance as the first possible target write. Admit traffic to one verified deployment only.
7. **Verify service.** With a dedicated test installation, verify a saved-watch sync, a protected purchase, dashboard and history reads, and a successful price check. Confirm persistence across requests and check the next authenticated runs of both schedules. Monitor errors, quota, connection usage and stale checks. Health alone cannot validate a retailer check. Remove the website outage notice only after affected services work. Record the UTC cutover time, deployment identifier, verification results and remaining recovery steps without recording customer data or credentials.

### Rollback and retirement

- **Before any target write**, keep traffic paused and confirm Neon still matches the archive. If Neon is healthy and unchanged, return to the verified source configuration, check health and reads, then resume one writer. If Neon remains unavailable, keep maintenance enabled.
- **After a possible target write**, freeze again and drain all writers. Preserve both databases and make a fresh protected backup of the latest target state. Reconcile newer purchases, changes, deletions and counts before switching elsewhere. A blind Vercel rollback can restore old environment settings and lose new data. Prefer fixing the deployment against the current authoritative database.
- **Before retiring Neon**, verify stable production reads, writes and scheduled checks. Rehearse a restore of the encrypted migration archive in a separate, equally protected database and verify the recovered state and counts. Independently back up and test recovery of any newer Supabase data. Use the separate `export-private` stage in the transfer guide to back up Tracer records in the private Supabase schema. An archive check alone does not demonstrate a working restore.
- Keep Neon protected until recovery is demonstrated, retention obligations are addressed and retirement is approved. Then retire the legacy connection, prevent old deployments from using it, and record the decommissioning decision. Update the website disclosure, README and this guide to reflect the verified provider and any remaining copies.

## Website deployment and analytics

Run `npm run build -w @tracer/web` before publishing website changes. Check that the production deployment is ready, then verify the homepage, privacy page and calculators at `/compare/` and `/ar/`. Use `?campaign=qa-release` for internal checks. The [analytics module](../apps/web/src/acquisition.ts) excludes QA campaigns and records eligible website visits and Store handoffs. A handoff is a click. Check completed installations in the separate Store reports.

## Extension release

An API storage migration alone does not require a Chrome Web Store upload. For an extension update, first verify the production endpoints and disclosures. Build from the repository root.

```bash
VITE_TRACER_API_BASE_URL=https://api.tracercart.com \
VITE_TRACER_DASHBOARD_BASE_URL=https://www.tracercart.com \
npm run build:release -w @tracer/extension
```

## Extension update checklist

Use this checklist for each update to the existing [Tracer Store listing](https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm).

1. Keep the extension version consistent in `apps/extension/public/manifest.json`, `apps/extension/package.json`, and its workspace entry in `package-lock.json`. Use a version higher than the latest uploaded Store package.
2. Run the repository quality checks and monitoring verification before preparing a release:

   ```bash
   npm run typecheck
   npm test
   npm run lint
   npm run build
   npm run verify:monitoring
   ```

3. Run the customer `build:release` command above with the production HTTPS endpoints. Package only the contents of `apps/extension/release`. Confirm the ZIP has `manifest.json` at its root, the intended version and permissions, and no environment files or demo price overrides.
4. Reload the unpacked extension after rebuilding it and check the changed customer flow. For receipt capture, verify the discounted item price separately from the final order charge including delivery and fees. An explanatory VAT amount must not replace the total. Confirm purchase confirmation screens fit the popup and saved-item monitoring does not open product tabs.
5. Commit reviewed source changes and release evidence, then push them to `main`. Keep private receipts, browser screenshots containing customer information, local preview files, and credentials out of the public repository.
6. Upload the customer ZIP to the existing Store item. Review package validation and any changed permission or privacy declarations, then submit for review. Uploading a draft alone does not publish an update.
7. Record the submitted version and review status with the date. Keep “prepared”, “submitted”, and “published” distinct. GitHub, the local unpacked extension, and the Store package each have their own update step.
8. After approval and publication, confirm the public version and check that an installed Store copy receives it. Recheck the changed flow against the production services.

If an extension release fails, keep the API compatible with previously installed versions and follow the Store recovery process independently of the database.

The [0.1.6 investigation report](receipt-total-and-confirmation-fix-2026-10-10.md) records that release's parser and layout evidence and the browser checks that remained blocked. Check the current Store version separately.
