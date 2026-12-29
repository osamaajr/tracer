# Staged Tracer database transfer

This operator tool moves the single Tracer state row and optional aggregate growth counts. It runs on a trusted server with Node 24 or later and the project's existing postgres.js dependency. It never edits the source or switches production traffic. It is **not** a database-wide backup, replication service or conflict resolver.

Use a private operator shell with tracing disabled. Inject secrets via a trusted secret manager into the individual process. Never put them in arguments, logs, a repository, a public build, chat or an exported shell history. Keep the archive and its recovery key in separate protected storage. The tool holds the Tracer document and encrypted archive in memory. Allow several times the total document size.

## Environment

| Variable | Requirement |
| --- | --- |
| TRACER_SOURCE_URL | Native PostgreSQL connection URI for the source database. Use a read-only login with access to the full public Tracer tables. |
| TRACER_TARGET_URL | Native PostgreSQL connection URI for an isolated new database. Use its schema-owning server-side role. For Supabase use the direct database or session pooler, never a browser key. |
| TRACER_BACKUP_PATH | Absolute path to a new file in a private directory outside the checkout, with directory permissions 0700. An existing file is never replaced. |
| TRACER_BACKUP_KEY | Fresh 32 random bytes encoded as exactly 64 hexadecimal characters. Generate and retain in the secret manager before export. No automatic key creation or printing. |
| TRACER_WRITE_FREEZE | Only for copy or restore. The exact value acknowledged confirms that the operator has separately frozen writes. It does not freeze any service by itself. |

Remote connections require a validated TLS certificate and matching DNS name. Supply any required trusted additional CA when starting Node via NODE_EXTRA_CA_CERTS. Query-string connection options are ignored, including sslmode, routing and search path settings. Use a hostname that supports direct TLS verification. Leave TRACER_LOCAL_FIXTURE unset. The optional value loopback-only restricts the tool to synthetic connections at exactly 127.0.0.1 and disables TLS for that mode.

## Stages

Run from the checkout root. Each command exits nonzero on failure. A successful command confirms only that stage.

For a new empty project, the optional command `node scripts/db-transfer/tracer.mjs prepare` takes only TRACER_TARGET_URL. It creates a private schema with empty tables, enables row-level security and verifies permissions and emptiness. It refuses existing schemas. This step does not authorise cutover.

1. **Inventory.** Set only the source secret. Run `node scripts/db-transfer/tracer.mjs inspect`. This reads a repeatable, read-only snapshot, checks the relation layout, validates access and the single state object, and inspects all aggregate rows without applying a retention filter. It prints the document size and fixed collection counts only. No archive is created. Stop if unexpected data or schema objects are detected. A blocked or over-quota source must be recovered before continuing.
2. **Freeze.** Stop all writers to the source and target, including API writes, clients, webhooks and recurring jobs. Drain pending writes and prevent automatic restarts. Verify this independently. Keep both sides frozen through final verification. Never use the acknowledgement flag as a substitute.
3. **Back up.** Set the source, fresh backup path and key. Run `node scripts/db-transfer/tracer.mjs export`. It creates a 0600 AES-256-GCM archive exclusively, synchronises the file, reopens it and verifies its contents. The format includes the raw JSONB state text, PostgreSQL-normalised object text, and every growth row if present. Later failures leave the archive intact. If export is interrupted, use a new path and validate before use.
4. **Offline check.** With just the backup path and key run `node scripts/db-transfer/tracer.mjs check`. Retain a durable copy and test the recovery key. Before production cutover, rehearse recovery using a separate empty test destination with the same privacy protections as production.
5. **Copy.** Supply all five variables. Run `node scripts/db-transfer/tracer.mjs copy`. The frozen source must match the authenticated archive. A single target transaction creates the private tracer schema and both tables if absent, obtains locks, revokes access from PUBLIC and the Supabase API roles, and rejects unexpected grants. The target must be empty or already an exact match. An API-created empty document still counts as an existing record. Before an insert the tool checks the current database size plus twice the uncompressed document size and 512 bytes per growth row against a 450 MB budget. It checks actual database size again before commit. This is a conservative estimate. Check the provider dashboard for other usage and free quotas as well. Do not boot the API against a new destination first.
6. **Verify.** The copy verifies in the transaction and again after commit, then rechecks the source. Independently run `node scripts/db-transfer/tracer.mjs verify` with both URLs and the archive. This stage is read-only. It compares complete canonical JSONB text and growth rows in fixed primary-key order with C collation, checks target privacy, and checks the original source representation. No records are logged.
7. **Cut over separately.** Point only server-side application traffic at the verified destination. The application must explicitly use tracer.tracer_state and tracer.tracer_growth_counts or have a correctly verified private search path. Keep tracer outside exposed API schemas. Smoke-test read-only access before admitting writers. Retain the former database unchanged and protected until a separate retention decision. Never leave two writable primaries.

If any step fails, do not cut over. A connection error or failed verification after commit can leave the target populated. Repeat verify while frozen. Preserve both databases and archives, reconcile any drift, and use a new empty target if necessary. Do not erase, truncate or replace a different destination. Before the destination accepts any new writes, traffic can return to the original unchanged source. After new writes, switching back without reconciliation can lose data.

## Recovery from a saved archive

With only TRACER_BACKUP_PATH, TRACER_BACKUP_KEY, TRACER_TARGET_URL and the write-freeze acknowledgement, run `node scripts/db-transfer/tracer.mjs restore` against a fresh isolated destination. This mode verifies the authenticated archive and destination before and after commit without querying a live source. It cannot recover newer changes made after the export. Use copy for normal migrations.

## Backing up Supabase after the switch

With only TRACER_TARGET_URL, TRACER_BACKUP_PATH and a new TRACER_BACKUP_KEY, run `node scripts/db-transfer/tracer.mjs export-private`. This reads the two private Tracer tables in a single read-only snapshot and refuses an empty or exposed target. Keep the archive and recovery key separately. Check and restore it on a fresh isolated database using the procedure above before retiring the old provider. This backs up Tracer records only. It does not cover other Supabase services or role settings.

## Limits and tests

The source guard expects no other user relations, sequences or large objects. It checks named columns, types, order, primary keys and unexpected table behaviours. It does not migrate unrelated database objects, roles, functions, secrets, or provider configuration. Legacy JSONB strings are unpacked up to 16 layers. The destination receives a JSONB object. Unknown fields and numeric precision stay in the PostgreSQL text representation. The growth table may be absent at source and empty at destination.

- Offline synthetic tests use `node --test scripts/db-transfer/fixture-check.mjs`.
- For a local integration rehearsal, use an isolated PostgreSQL instance that listens on a trusted private Unix socket, with a fixture role and two dedicated disposable databases named transfer_src and transfer_dst. Set TRACER_FIXTURE_SOCKET to its absolute directory and TRACER_FIXTURE_PORT to its socket port. Run `node scripts/db-transfer/socket-fixture.mjs`. No production URLs are accepted. This runner creates and retains synthetic rows in those two databases only. It exercises encrypted recovery, unknown fields, optional growth data, source drift, idempotence and conflict refusal. Use a new empty pair to rerun the missing-table scenario.
