import type postgres from 'postgres';
import { earliestGrowthWeek, type GrowthCount, type GrowthStore } from '../growth';

export function postgresGrowthStore(sql: ReturnType<typeof postgres>, privateSchema = false): GrowthStore {
  const table = () => sql(privateSchema ? 'tracer.tracer_growth_counts' : 'tracer_growth_counts');
  // Initialise on demand so a failure here cannot block purchase or watch APIs.
  let setup: Promise<void> | undefined;
  function ready() {
    if (privateSchema) return Promise.resolve();
    setup ??= sql.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(71304202)`;
      await tx`
        CREATE TABLE IF NOT EXISTS tracer_growth_counts (
          week date NOT NULL,
          version varchar(24) NOT NULL,
          event varchar(20) NOT NULL,
          count integer NOT NULL CHECK (count > 0),
          PRIMARY KEY (week, version, event)
        )
      `;
    }).catch((error: unknown) => {
      setup = undefined;
      throw error;
    });
    return setup;
  }

  return {
    async increment({ week, version, event }) {
      await ready();
      // One statement, including cleanup. No activity log, client ID, exact
      // timestamp, or read/modify/write of the shared customer JSONB row.
      await sql`
        WITH expired AS (
          DELETE FROM ${table()} WHERE week < ${earliestGrowthWeek()}::date
        )
        INSERT INTO ${table()} AS current_counts (week, version, event, count)
        VALUES (${week}::date, ${version}, ${event}, 1)
        ON CONFLICT (week, version, event)
        DO UPDATE SET count = current_counts.count + 1
      `;
    },
    async counts() {
      await ready();
      return sql<GrowthCount[]>`
        SELECT to_char(week, 'YYYY-MM-DD') AS week, version, event, count
        FROM ${table()}
        WHERE week >= ${earliestGrowthWeek()}::date
      `;
    },
  };
}
