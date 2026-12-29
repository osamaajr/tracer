import postgres from "postgres";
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

  constructor(databaseUrl: string) {
    super("");
    this.sql = postgres(databaseUrl, { max: 1, idle_timeout: 20, prepare: false });
    const growth = postgresGrowthStore(this.sql);
    this.growth = {
      increment: m => this.quota.run(() => growth.increment(m)),
      counts: () => this.quota.run(() => growth.counts()),
    };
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
           AND jsonb_typeof(value -> 'monitoringPreferences') = 'array' AS healthy
        FROM (
          SELECT CASE WHEN jsonb_typeof(state) = 'string' THEN (state #>> '{}')::jsonb
                      ELSE state END AS value
          FROM tracer_state WHERE id = 1
        ) AS stored
      `;
      if (!rows[0]?.healthy) throw new Error("Invalid Tracer database state");
    });
  }

  // A dashboard or sync response consumes several projections of the exact
  // same row. Keep the snapshot local to this one read-only request.
  async snapshot() {
    const state = await this.read();
    const view = new class extends FileTracerRepository {
      protected override async read() { return state; }
      protected override async mutate<T>(): Promise<T> { throw new Error("Read-only snapshot"); }
    }("");
    return view as Pick<FileTracerRepository,
      "listPurchasesForUser" | "getMonitoringPreference" | "listProductsByIds" |
      "listOpportunitiesForUser" | "listLatestObservationsByProductIds" |
      "listActivityEventsForPurchases" | "listPriceObservationsByProductIds">;
  }

  protected override read(): Promise<StoreState> {
    return this.quota.run(() => this.readState());
  }

  private async readState(): Promise<StoreState> {
    await this.initialize();
    const rows = await this.sql<{ state: StoreState }[]>`
      SELECT state FROM tracer_state WHERE id = 1
    `;
    return decodeState(rows[0]?.state ?? emptyStore);
  }

  protected override mutate<T>(mutator: (state: StoreState) => T): Promise<T> {
    return this.quota.run(() => this.writeState(mutator));
  }

  private async writeState<T>(mutator: (state: StoreState) => T): Promise<T> {
    await this.initialize();
    const committed = await this.sql.begin(async (transaction) => {
      const rows = await transaction<{ state: StoreState }[]>`
        SELECT state FROM tracer_state WHERE id = 1 FOR UPDATE
      `;
      const state = decodeState(rows[0]?.state ?? emptyStore);
      // Idle worker claims rebuild the array even when no rows are due.
      // Compare persisted JSON before transferring the whole state back to
      // Postgres. Actual claims, lease renewals and expiry still write.
      const before = JSON.stringify(state);
      const result = mutator(state);
      if (JSON.stringify(state) === before) return { result };
      await transaction`
        UPDATE tracer_state SET state = ${this.sql.json(state as unknown as postgres.JSONValue)}::jsonb WHERE id = 1
      `;
      return { result };
    });
    return committed.result;
  }

  private initialize(): Promise<void> {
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

function decodeState(raw: unknown): StoreState {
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
  if (!Array.isArray(state.savedWatches)) state.savedWatches = [];
  return clone(state as unknown as StoreState);
}
