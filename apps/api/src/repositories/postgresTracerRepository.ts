import postgres from "postgres";
import { parseLockedState } from "./parseLockedState";
import { supabaseRoot } from "./supabaseRoot";
import { DatabaseQuotaGuard } from "../databaseQuota";
import type { GrowthStore } from "../growth";
import { postgresGrowthStore } from "./postgresGrowthStore";
import { FileTracerRepository } from "./fileTracerRepository";
import { clone, emptyStore, type StoreState } from "./fileStore";

/**
 * Keeps the existing repository semantics while making each write atomic and
 * durable across API restarts. The row lock also serializes monitoring and
 * extension requests when they arrive at the same time.
 */
export class PostgresTracerRepository extends FileTracerRepository {
  readonly growth: GrowthStore;
  private readonly quota = new DatabaseQuotaGuard();
  private readonly sql: ReturnType<typeof postgres>;
  private initialized: Promise<void> | null = null;

  constructor(databaseUrl: string, private readonly privateSchema = false) {
    super("");
    const pool = { max: 1, idle_timeout: 20, connect_timeout: 12, prepare: false };
    if (privateSchema) {
      // Use only the endpoint and credentials. Marketplace URL options must
      // never override the certificate, hostname check or pooling settings.
      const target = new URL(databaseUrl);
      this.sql = postgres({
        ...pool,
        host: target.hostname, port: Number(target.port || 5432),
        database: decodeURIComponent(target.pathname.slice(1)),
        username: decodeURIComponent(target.username),
        password: decodeURIComponent(target.password),
        ssl: { ca: supabaseRoot, rejectUnauthorized: true, servername: target.hostname },
        fetch_types: false, onnotice: () => {},
      });
    } else {
      this.sql = postgres(databaseUrl, pool);
    }
    const growth = postgresGrowthStore(this.sql, privateSchema);
    this.growth = {
      increment: m => this.quota.run(() => growth.increment(m)),
      counts: () => this.quota.run(() => growth.counts()),
    };
  }

  private get stateTable() {
    return this.sql(this.privateSchema ? "tracer.tracer_state" : "tracer_state");
  }

  async close(): Promise<void> {
    await this.sql.end();
  }

  // Validate the same required collections as decodeState without transferring
  // every shopper's order history to the API for a health probe. This read
  // performs no schema setup or writes, and supports the legacy JSON string.
  async checkHealth(): Promise<void> {
    await this.quota.run(async () => {
      const rows = await this.sql<{ healthy: boolean }[]>`
        SELECT jsonb_typeof(value -> 'products') = 'array'
           AND jsonb_typeof(value -> 'purchases') = 'array'
           AND jsonb_typeof(value -> 'observations') = 'array'
           AND jsonb_typeof(value -> 'opportunities') = 'array'
           AND jsonb_typeof(value -> 'activityEvents') = 'array'
           AND jsonb_typeof(value -> 'monitoringPreferences') = 'array'
           AND (value -> 'savedWatches' IS NULL OR jsonb_typeof(value -> 'savedWatches') = 'array') AS healthy
        FROM (
          SELECT CASE WHEN jsonb_typeof(state) = 'string' THEN (state #>> '{}')::jsonb
                      ELSE state END AS value
          FROM ${this.stateTable} WHERE id = 1
        ) AS stored
      `;
      if (!rows[0]?.healthy) throw new Error("Invalid Tracer database state");
    });
  }

  // One consistent, read-only projection per request. The global state and
  // saved watchlist stay in Postgres. Never pass a projection to writeState.
  async snapshot(userId: string, scope: "dashboard" | "sync" | "history", purchaseId?: string) {
    if (!userId || (scope === "history" && !purchaseId)) throw new Error("Missing snapshot scope");
    const state = await this.quota.run(async () => {
      const rows = await this.sql<{ state: StoreState }[]>`
        WITH requested AS (
          SELECT ${userId}::text AS uid, ${scope}::text AS purpose, ${purchaseId ?? null}::text AS target
        ), stored AS MATERIALIZED (
          SELECT CASE WHEN jsonb_typeof(state) = 'string' THEN (state #>> '{}')::jsonb
                      ELSE state END AS value
          FROM ${this.stateTable} WHERE id = 1
        ), owned AS MATERIALIZED (
          SELECT p.item, p.pos
          FROM stored s CROSS JOIN requested r
          CROSS JOIN LATERAL jsonb_array_elements(s.value -> 'purchases') WITH ORDINALITY p(item, pos)
          WHERE p.item -> 'userId' = to_jsonb(r.uid)
            AND (r.purpose <> 'history' OR p.item -> 'id' = to_jsonb(r.target))
        )
        SELECT jsonb_build_object(
          'purchases', ARRAY(SELECT item FROM owned ORDER BY pos),
          'monitoringPreferences', CASE WHEN r.purpose = 'dashboard' THEN ARRAY(
            SELECT pref.item FROM jsonb_array_elements(s.value -> 'monitoringPreferences') WITH ORDINALITY pref(item, pos)
            WHERE pref.item -> 'userId' = to_jsonb(r.uid) ORDER BY pref.pos
          ) ELSE ARRAY[]::jsonb[] END,
          'opportunities', CASE WHEN r.purpose <> 'history' THEN ARRAY(
            SELECT o.item FROM jsonb_array_elements(s.value -> 'opportunities') WITH ORDINALITY o(item, pos)
            WHERE o.item -> 'userId' = to_jsonb(r.uid) ORDER BY o.pos
          ) ELSE ARRAY[]::jsonb[] END,
          'products', CASE WHEN r.purpose = 'dashboard' AND EXISTS (SELECT FROM owned) THEN ARRAY(
            SELECT p.item FROM jsonb_array_elements(s.value -> 'products') WITH ORDINALITY p(item, pos)
            WHERE p.item -> 'id' IN (SELECT item -> 'productId' FROM owned) ORDER BY p.pos
          ) ELSE ARRAY[]::jsonb[] END,
          'activityEvents', CASE WHEN r.purpose <> 'history' AND EXISTS (SELECT FROM owned) THEN ARRAY(
            SELECT ranked.item FROM (
              SELECT e.item, e.pos, row_number() OVER (
                PARTITION BY e.item -> 'purchaseId'
                ORDER BY (e.item ->> 'occurredAt') COLLATE "C" DESC, e.pos
              ) AS recent
              FROM jsonb_array_elements(s.value -> 'activityEvents') WITH ORDINALITY e(item, pos)
              WHERE e.item -> 'userId' = to_jsonb(r.uid)
                AND e.item -> 'purchaseId' IN (SELECT item -> 'id' FROM owned)
            ) AS ranked
            WHERE ranked.recent <= CASE WHEN r.purpose = 'dashboard' THEN 8 ELSE 100 END
            ORDER BY ranked.pos
          ) ELSE ARRAY[]::jsonb[] END,
          'observations', CASE WHEN r.purpose <> 'sync' AND EXISTS (SELECT FROM owned) THEN ARRAY(
            SELECT ranked.item FROM (
              -- Match the stable timestamp sort used by FileTracerRepository.
              -- Latest takes the first tie, history slices from the end.
              SELECT o.item, o.pos, row_number() OVER (
                PARTITION BY o.item -> 'productId'
                ORDER BY (o.item ->> 'observedAt') COLLATE "C" DESC,
                         CASE WHEN r.purpose = 'history' THEN -o.pos ELSE o.pos END
              ) AS recent
              FROM jsonb_array_elements(s.value -> 'observations') WITH ORDINALITY o(item, pos)
              WHERE o.item -> 'productId' IN (SELECT item -> 'productId' FROM owned)
            ) AS ranked
            WHERE ranked.recent <= CASE WHEN r.purpose = 'history' THEN 5000 ELSE 1 END
            ORDER BY ranked.pos
          ) ELSE ARRAY[]::jsonb[] END
        ) AS state
        FROM stored s CROSS JOIN requested r
        WHERE jsonb_typeof(s.value -> 'products') = 'array'
          AND jsonb_typeof(s.value -> 'purchases') = 'array'
          AND jsonb_typeof(s.value -> 'observations') = 'array'
          AND jsonb_typeof(s.value -> 'opportunities') = 'array'
          AND jsonb_typeof(s.value -> 'activityEvents') = 'array'
          AND jsonb_typeof(s.value -> 'monitoringPreferences') = 'array'
          AND (s.value -> 'savedWatches' IS NULL OR jsonb_typeof(s.value -> 'savedWatches') = 'array')
      `;
      return decodeState(rows[0]?.state);
    });
    const view = new class extends FileTracerRepository {
      protected override async read() { return state; }
      protected override async mutate<T>(): Promise<T> { throw new Error("Read-only snapshot"); }
    }("");
    return view as Pick<FileTracerRepository,
      "listPurchasesForUser" | "getMonitoringPreference" | "listProductsByIds" |
      "listOpportunitiesForUser" | "listLatestObservationsByProductIds" |
      "listActivityEventsForPurchases" | "listPriceObservationsByProductIds">;
  }

  // A scheduled poll with no work should transfer one boolean, not the entire
  // application state. Only skip when we can prove every last attempt is recent
  // and no lease needs attention. Always re-evaluate work under the write lock.
  override async claimSavedWatches(now: string, limit: number) {
    const epoch = Date.parse(now);
    if (!Number.isFinite(epoch)) throw new Error("Invalid watch poll time");
    const since = (days: number) => new Date(epoch - days * 86400000).toISOString();
    const canonical = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$";
    const due = await this.quota.run(async () => {
      const rows = await this.sql<{ pending: boolean }[]>`
        WITH stored AS MATERIALIZED (
          SELECT CASE WHEN jsonb_typeof(state) = 'string' THEN (state #>> '{}')::jsonb
                      ELSE state END AS value
          FROM ${this.stateTable} WHERE id = 1
        )
        SELECT EXISTS (
          SELECT 1 FROM jsonb_array_elements(value -> 'savedWatches') AS item
          WHERE (item ->> 'lastAttemptedAt' IS NULL OR item ->> 'lastAttemptedAt' !~ ${canonical}
            OR (item ->> 'lastAttemptedAt') COLLATE "C" <= ${since(1)})
            OR (item ->> 'lastSyncedAt' IS NULL OR item ->> 'lastSyncedAt' !~ ${canonical}
            OR (item ->> 'lastSyncedAt') COLLATE "C" <= ${since(45)})
        ) AS pending FROM stored WHERE jsonb_typeof(value -> 'products') = 'array'
          AND jsonb_typeof(value -> 'purchases') = 'array'
          AND jsonb_typeof(value -> 'observations') = 'array'
          AND jsonb_typeof(value -> 'opportunities') = 'array'
          AND jsonb_typeof(value -> 'activityEvents') = 'array'
          AND jsonb_typeof(value -> 'monitoringPreferences') = 'array'
      `;
      if (typeof rows[0]?.pending !== "boolean") throw new Error("Invalid Tracer database state");
      return rows[0].pending;
    });
    return due ? super.claimSavedWatches(now, limit) : [];
  }

  protected override read(): Promise<StoreState> {
    return this.quota.run(() => this.readState());
  }

  private async readState(): Promise<StoreState> {
    await this.initialize();
    const rows = await this.sql<{ state: StoreState }[]>`
      SELECT state FROM ${this.stateTable} WHERE id = 1
    `;
    return decodeState(rows[0]?.state);
  }

  protected override mutate<T>(mutator: (state: StoreState) => T): Promise<T> {
    return this.quota.run(() => this.writeState(mutator));
  }

  private async writeState<T>(mutator: (state: StoreState) => T): Promise<T> {
    await this.initialize();
    const committed = await this.sql.begin(async (transaction) => {
      const rows = await transaction<{ state: string }[]>`
        SELECT (CASE WHEN jsonb_typeof(state) = 'string' THEN (state #>> '{}')::jsonb
                     ELSE state END)::text AS state FROM ${this.stateTable} WHERE id = 1 FOR UPDATE
      `;
      const state = decodeState(parseLockedState(rows[0]?.state), true);
      // Idle worker claims rebuild the array even when no rows are due.
      // Compare persisted JSON before transferring the whole state back to
      // Postgres. Actual claims, lease renewals and expiry still write.
      const before = JSON.stringify(state);
      const result = mutator(state);
      if (JSON.stringify(state) === before) return { result };
      await transaction`
        UPDATE ${this.stateTable} SET state = ${this.sql.json(state as unknown as postgres.JSONValue)}::jsonb WHERE id = 1
      `;
      return { result };
    });
    return committed.result;
  }

  private initialize(): Promise<void> {
    // The private schema is provisioned separately. A missing state is a
    // deployment failure, never permission to replace a customer's data.
    if (this.privateSchema) return Promise.resolve();
    this.initialized ??= (async () => {
      await this.sql.begin(async (transaction) => {
        await transaction`SELECT pg_advisory_xact_lock(71304201)`;
        await transaction`
          CREATE TABLE IF NOT EXISTS tracer_state (
            id integer PRIMARY KEY CHECK (id = 1),
            state jsonb NOT NULL
          )
        `;
        await transaction`
          INSERT INTO tracer_state (id, state)
          VALUES (1, ${this.sql.json(emptyStore as unknown as postgres.JSONValue)}::jsonb)
          ON CONFLICT (id) DO NOTHING
        `;
      });
    })().catch((error: unknown) => {
      this.initialized = null;
      throw error;
    });
    return this.initialized;
  }
}

function decodeState(raw: unknown, owned = false): StoreState {
  // Earlier deployments serialized the state before passing it to postgres.js,
  // which serialized it again and stored a JSONB string. Decode those rows once
  // without replacing any existing purchases or price history.
  const value: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!value || typeof value !== "object") {
    throw new Error("Invalid Tracer database state");
  }
  const state = value as Record<string, unknown>;
  if (
    !Array.isArray(state.products) ||
    !Array.isArray(state.purchases) ||
    !Array.isArray(state.observations) ||
    !Array.isArray(state.opportunities) ||
    !Array.isArray(state.activityEvents) ||
    !Array.isArray(state.monitoringPreferences)
  ) {
    throw new Error("Invalid Tracer database state");
  }
  if (state.savedWatches === undefined) state.savedWatches = [];
  if (!Array.isArray(state.savedWatches)) throw new Error("Invalid Tracer database state");
  return (owned ? state : clone(state)) as unknown as StoreState;
}
