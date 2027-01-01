# Production deployment and recovery

**Database status on 1 January 2027.** The production API switched to Supabase in London at 00:25 UTC after an encrypted backup, isolated restore and full comparison with the frozen Neon source. Supabase now receives writes. Keep the provider explicitly set to `supabase`. The previous Neon copy is retained for recovery checks. Never promote a deployment with the previous provider settings or replay the migration over the live database.

## Architecture

| Component | Production setup |
| --- | --- |
| Website | Vercel project `tracer`, root `apps/web`, branch `main`, serving `www.tracercart.com` |
| API | Separate Vercel project, root `apps/api`, branch `main`, Node 24, London region `lhr1`, serving `api.tracercart.com` |
| Monitoring | One authenticated GET schedule in [vercel.json](../apps/api/vercel.json) for `/api/cron/saved` every 15 minutes |
| Extension | Separate English Chrome Web Store release. Chrome holds Saved and Collections. Users can opt in to sending saved watch details to the API. |

The API derives a user key from a random installation token sent over HTTPS. Treat the token as a bearer credential. Losing extension storage can prevent access to that installation’s records, including legacy data. There is no account recovery or cross-device sync.

The API stores watches, legacy purchase records, preferences and monitoring history together in one transactional JSONB row. Optional aggregate milestone counts have a separate table. The normalized schema in `packages/db` is outside this migration. The Vercel entry point `apps/api/index.js` imports the bundled `dist/server.cjs`. The in-process scheduler is disabled on Vercel. Other deployments can run the scheduler or a standalone worker for saved watches only. Earlier records remain available for authenticated historical reads and user-requested deletion. New purchase writes, checks and notifications are retired.

Keep both existing Vercel projects, domain assignments and TLS certificates in place. The API uses the Fastify preset and `npm install --include=dev`. Run `npm run build -w @tracer/api` before publication. After a release verify that only the saved-watch schedule is active. Local development defaults to the file store.

## Production configuration

Set these only in the **API project's Production environment**. Keep credentials out of Git, command arguments, logs, websites, extension builds, preview deployments and all `VITE_` variables. Confirm the Vercel integration's project and environment scope before transferring records. Use synthetic data for development.

| Setting | Purpose |
| --- | --- |
| `TRACER_DATABASE_PROVIDER` unset or `neon` | Historical pre-migration setting only. Do not use on production after the switch. |
| `TRACER_DATABASE_PROVIDER=supabase` | Select the private `tracer` schema through `TRACER_DB_POSTGRES_URL`, the PostgreSQL connection URI supplied by the prefixed Vercel integration. Verify the London project identity and TLS configuration. An absent or invalid target URI or unknown provider must stop startup. |
| `TRACER_MAINTENANCE=1` | Deploy a frozen API. It returns HTTP 503 with `{"error":"maintenance"}`, `Retry-After: 300` and `Cache-Control: private, no-store` on every route, including health and reports. The worker and scheduler stop starting new cycles. Unset or set to `0` and redeploy to resume. |
| `CRON_SECRET` | Keep the existing random secret for the saved-watch schedule. Verify authenticated runs without printing the header. |
| `TRACER_MONITOR_TOKEN` | Optional, separate secret for the aggregate growth report. Keep it distinct from the cron secret. |

Environment changes take effect in a new deployment. Existing deployments retain their earlier settings. Confirm the active deployment and restart any separate workers after each change. The database provider setting selects one writer. It never copies records or reconciles two databases.

## Database migration

These steps document the original migration. For recovery after cutover, start with the latest Supabase backup and reconcile newer writes. Never repeat the original transfer on the live destination.

Use the [staged transfer guide](../scripts/db-transfer/README.md) for the operator-only variables, archive format, commands and stop conditions. The transfer tool uses separate source and target connections. Keep the backup and recovery key in separate protected locations outside the checkout.

1. **Prepare.** Publish the transition disclosure on [the privacy page](https://www.tracercart.com/privacy). Check available storage, connection capacity and transfer quota on both sides. Run the transfer tool's read-only `inspect` on Neon. A blocked or incomplete source requires recovery before proceeding. Keep local saving available. During an interruption, describe the affected checks alongside the relevant feature on the website.
2. **Freeze.** Keep Neon selected. Deploy the maintenance gate and confirm the exact maintenance response on `/health` and a normal read route. A quota-related 503 does not confirm a freeze. Stop independent workers and scheduled jobs, block access to older deployments and stop other writers. Drain in-flight requests and verify no writes can reach either database except the controlled migration. The transfer tool's acknowledgement flag alone cannot enforce this.
3. **Back up.** From the frozen source, run `export` to a new encrypted archive, then `check` with the recovery key. Preserve a durable copy. This archive covers Tracer's state and any growth rows. Inventory other database objects separately. Stop on unexpected records, missing access, unreadable backups or schema differences.
4. **Copy and verify.** Use `copy` against an isolated, empty target before starting the application there. The optional `prepare` stage creates empty tables only. Run `verify` independently after commit. Confirm the complete canonical state and ordered aggregate rows match the authenticated archive and the frozen source. Verify `tracer.tracer_state` and `tracer.tracer_growth_counts` have row-level security enabled, are outside exposed API schemas and are inaccessible to public and client roles. Keep both sides frozen if any check fails.
5. **Stage the destination.** Select `supabase` with maintenance still enabled and redeploy. Confirm the production API received the correct prefixed variable by name without displaying its value. Recheck the maintenance response. The frozen endpoint never connects to storage. Use independent read-only verification for the target and confirm the API role can access the private schema. Keep Neon protected against writes.
6. **Switch traffic.** Keep scheduled checks and external traffic paused while bringing up the target-backed API with maintenance disabled in a controlled deployment. Check `/health` for HTTP 200 and `{"ok":true,"service":"tracer-api"}`. Check authenticated reads with a dedicated test installation. If traffic cannot be isolated, treat removal of maintenance as the first possible target write. Admit traffic to one verified deployment only.
7. **Verify service.** With a dedicated test installation, verify a consented saved-watch sync, persistence across requests, a successful price check and subsequent sync. Remove the test watch and verify removal. Confirm legacy records still match the verified transfer and test historical reads only with authorized test data. Check the next authenticated saved-watch runs. Monitor errors, quota, connection usage and stale checks. Health alone cannot validate a retailer check. Restore the website’s live monitoring copy only after affected services work. Record the UTC cutover time, deployment identifier, verification results and remaining recovery steps without recording customer data or credentials.

### Rollback and retirement

- **Before any target write**, keep traffic paused and confirm Neon still matches the archive. If Neon is healthy and unchanged, return to the verified source configuration, check health and reads, then resume one writer. If Neon remains unavailable, keep maintenance enabled.
- **After a possible target write**, freeze again and drain all writers. Preserve both databases and make a fresh protected backup of the latest target state. Reconcile newer watches, preference changes, deletions and counts before switching elsewhere. A blind Vercel rollback can restore old environment settings and lose new data. Prefer fixing the deployment against the current authoritative database.
- **Before retiring Neon**, verify stable production reads, writes and scheduled checks. Rehearse a restore of the encrypted migration archive in a separate, equally protected database and verify the recovered state and counts. Independently back up and test recovery of any newer Supabase data. Use the separate `export-private` stage in the transfer guide to back up Tracer records in the private Supabase schema. An archive check alone does not demonstrate a working restore.
- Keep Neon protected until recovery is demonstrated, retention obligations are addressed and retirement is approved. Then retire the legacy connection, prevent old deployments from using it, and record the decommissioning decision. Update the website disclosure, README and this guide to reflect the verified provider and any remaining copies.

## Website deployment and analytics

Run `npm run build -w @tracer/web` before publishing website changes. Check that the production deployment is ready, then verify the English homepage, privacy page, guides and calculator at `/compare/`. Confirm `/ar`, `/ar/` and `/ar/index.html` redirect permanently to `/compare/` with the query preserved. The sitemap must list only current routes. Use `?campaign=qa-release` for internal checks. The [analytics module](../apps/web/src/acquisition.ts) excludes QA campaigns and records eligible website visits and Store handoffs. A handoff is a click. Check completed installations in the separate Store reports.

## Extension release

An API storage migration alone does not require a Chrome Web Store upload. For an extension update, first verify the production endpoints and disclosures. Build from the repository root. The existing `VITE_TRACER_DASHBOARD_BASE_URL` variable points to the public website for support links.

```bash
VITE_TRACER_API_BASE_URL=https://api.tracercart.com \
VITE_TRACER_DASHBOARD_BASE_URL=https://www.tracercart.com \
npm run build:release -w @tracer/extension
```

## Extension update checklist

Use this checklist for each update to the existing [Tracer Store listing](https://chromewebstore.google.com/detail/tracer/dhefgfndmihnonnclclmmjmgnhidgokm).

1. Keep the extension version consistent in `apps/extension/public/manifest.json`, `apps/extension/package.json`, and its workspace entry in `package-lock.json`. Use a version higher than the latest uploaded Store package.
2. Run the repository checks and verify the [Saved and Collections flow](universal-watchlist.md#local-verification) before packaging.

   ```bash
   npm run typecheck
   npm test
   npm run lint
   npm run build
   node --test apps/web/tests/initial-document.node.mjs
   ```

3. Run the customer `build:release` command above with the production HTTPS endpoints. Package only the contents of `apps/extension/release`. Confirm the ZIP has `manifest.json` at its root, the intended version and permissions, and no environment files or demo price overrides.
4. Reload the unpacked extension over an existing test installation. Verify English copy, Saved, Collections and local-only saving. Check consent, price alerts and removal of test watches against the intended API. Confirm previous records survive the upgrade, monitoring opens no product tabs and no retired checkout controls appear.
5. Commit reviewed source changes and release evidence, then push them to `main`. Keep private links, browser screenshots containing customer information, local preview files and credentials out of the public repository.
6. Upload the customer ZIP to the existing Store item. Review package validation and any changed permission or privacy declarations, then submit for review. Uploading a draft alone does not publish an update.
7. Record the submitted version and review status with the date. Keep “prepared”, “submitted”, and “published” distinct. GitHub, the local unpacked extension, and the Store package each have their own update step.
8. After approval and publication, confirm the public version and check that an installed Store copy receives it. Recheck the changed flow against the production services.

If an extension release fails, keep the API compatible with previously installed versions and follow the Store recovery process independently of the database.
