import { URL } from 'node:url';
import { requireSafe, validate, planInsert, matchSource, checkCapacity } from './backup.mjs';

export function connectionOptions(uri, local = false) {
  const url = new URL(uri);
  const loopback = url.hostname === '127.0.0.1';
  requireSafe(['postgres:', 'postgresql:'].includes(url.protocol) && !url.hash &&
    url.username && /^\/[a-z0-9_.-]+$/i.test(url.pathname) && /^[a-z0-9.-]+$/i.test(url.hostname) &&
    !url.hostname.includes('..'), 'invalid_database_endpoint');
  // Never forward query parameters as server settings, driver options or
  // search_path. Remote links always require a validated certificate.
  requireSafe(local ? loopback : !loopback && url.password && url.hostname !== 'localhost', 'invalid_database_endpoint');
  return {
    host: url.hostname, port: Number(url.port || 5432), database: url.pathname.slice(1),
    username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: local ? false : { rejectUnauthorized: true, servername: url.hostname },
    max: 1, prepare: false, fetch_types: false, connect_timeout: 15, idle_timeout: 10,
    debug: false, onnotice: () => {}, connection: { application_name: 'tracer-db-transfer' },
  };
}

export async function configure(tx, readOnly) {
  await tx`SET LOCAL search_path = pg_catalog`;
  await tx`SET LOCAL lock_timeout = '5s'`;
  await tx`SET LOCAL statement_timeout = '90s'`;
  await tx`SET LOCAL row_security = off`;
  await tx`SET LOCAL DateStyle = 'ISO, YMD'`;
  const [flags] = await tx`SELECT current_setting('transaction_read_only') AS access,
    current_setting('transaction_isolation') AS isolation`;
  requireSafe(flags.access === (readOnly ? 'on' : 'off') && flags.isolation === 'repeatable read', 'transaction_mode');
}

const expected = {
  tracer_state: 'id:integer,state:jsonb',
  tracer_growth_counts: 'week:date,version:character varying(24),event:character varying(20),count:integer',
};

async function layout(tx, source) {
  // Do not silently skip another application table, inherited data, hidden
  // columns, a materialized view, a foreign table or a nonstandard layout.
  const schema = source ? 'public' : 'tracer';
  if (source) {
    const [objects] = await tx`SELECT EXISTS(SELECT 1 FROM pg_largeobject_metadata) AS present`;
    requireSafe(!objects.present, 'unexpected_large_objects');
  }
  const relations = await tx`
    SELECT n.nspname AS ns, c.relname AS name, c.relkind AS kind,
      c.relhassubclass OR c.relispartition OR c.relhasrules OR EXISTS (
        SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal
      ) AS special,
      (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
       FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
      (SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p') AS pk
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','m','f','v','S')
      AND (n.nspname=${schema} OR
        (${source}::boolean AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'))
  `;
  for (const r of relations) {
    requireSafe(r.ns === schema && Object.hasOwn(expected, r.name) && r.kind === 'r' &&
      !r.special && r.columns === expected[r.name] &&
      r.pk === (r.name === 'tracer_state' ? 'PRIMARY KEY (id)' : 'PRIMARY KEY (week, version, event)'),
    'unexpected_database_layout');
  }
  requireSafe(relations.some(r => r.name === 'tracer_state'), 'state_table_missing');
  return relations.some(r => r.name === 'tracer_growth_counts');
}

async function read(tx, source) {
  const growthPresent = await layout(tx, source);
  const schema = source ? 'public' : 'tracer';
  // Keep JSONB numeric precision and arbitrary extension fields. Archive
  // legacy text verbatim as well as its normalized PostgreSQL representation.
  const states = await tx`
    WITH RECURSIVE documents (id, doc, layer) AS (
      SELECT id, state, 0 FROM ${tx(schema)}.tracer_state
      UNION ALL
      SELECT id, (doc #>> '{}')::jsonb, layer+1 FROM documents
      WHERE jsonb_typeof(doc)='string' AND layer<16
    )
    SELECT d.id, d.doc::text AS canonical,
      CASE WHEN d.layer>0 THEN s.state::text END AS original
    FROM documents d JOIN ${tx(schema)}.tracer_state s ON d.id=s.id
    WHERE d.doc IS NULL OR jsonb_typeof(d.doc)<>'string' OR d.layer=16
    LIMIT 2
  `;
  const growth = growthPresent ? await tx`
    SELECT week::text AS week, version, event, count FROM ${tx(schema)}.tracer_growth_counts
    ORDER BY week, version COLLATE "C", event COLLATE "C"
  ` : [];
  if (!source && states.length === 0 && growth.length === 0) return null;
  requireSafe(states.length === 1 && states[0].id === 1, 'single_state_row_required');
  const { canonical, original } = states[0];
  return validate({ format: 1, raw: original ?? canonical, canonical, growthPresent, growth: Array.from(growth) });
}

export function readSnapshot(sql, source) {
  return sql.begin('isolation level repeatable read read only', async tx => {
    await configure(tx, true);
    if (!source) await enforcePrivate(tx);
    return read(tx, source);
  });
}

async function enforcePrivate(tx) {
  // No privileges for PUBLIC or any non-owner role, including column grants.
  const [schema] = await tx`
    SELECT n.nspowner = current_user::regrole::oid AND current_user NOT IN ('anon','authenticated','service_role')
      AND NOT EXISTS (SELECT 1 FROM aclexplode(n.nspacl) a WHERE a.grantee<>n.nspowner)
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c WHERE c.relnamespace=n.oid AND c.relkind='r' AND (
          NOT c.relrowsecurity OR c.relowner<>n.nspowner OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee<>c.relowner)
          OR EXISTS (SELECT 1 FROM pg_attribute col, LATERAL aclexplode(col.attacl) a
            WHERE col.attrelid=c.oid AND a.grantee<>c.relowner)
        )
      ) AS private
    FROM pg_namespace n WHERE n.nspname='tracer'
  `;
  requireSafe(schema?.private, 'target_not_private');
  const [role] = await tx`
    SELECT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role') AND (
        has_schema_privilege(r.oid, 'tracer', 'USAGE,CREATE') OR
        has_table_privilege(r.oid, 'tracer.tracer_state', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
        has_table_privilege(r.oid, 'tracer.tracer_growth_counts', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      )
    ) AS exposed
  `;
  requireSafe(!role.exposed, 'target_role_inherits_permissions');
}

async function provision(tx) {
  const [clash] = await tx`SELECT to_regclass('public.tracer_state') IS NOT NULL
    OR to_regclass('public.tracer_growth_counts') IS NOT NULL AS conflict`;
  requireSafe(!clash.conflict, 'target_public_tables_present');
  await tx`CREATE SCHEMA IF NOT EXISTS tracer`;
  await tx`CREATE TABLE IF NOT EXISTS tracer.tracer_state (
    id integer PRIMARY KEY CHECK (id=1), state jsonb NOT NULL
  )`;
  await tx`CREATE TABLE IF NOT EXISTS tracer.tracer_growth_counts (
    week date NOT NULL, version varchar(24) NOT NULL, event varchar(20) NOT NULL,
    count integer NOT NULL CHECK (count>0), PRIMARY KEY (week, version, event)
  )`;
  await tx`LOCK TABLE tracer.tracer_state, tracer.tracer_growth_counts IN ACCESS EXCLUSIVE MODE`;
  await tx`REVOKE ALL ON SCHEMA tracer FROM PUBLIC`;
  await tx`REVOKE ALL ON TABLE tracer.tracer_state, tracer.tracer_growth_counts FROM PUBLIC`;
  // The API uses the private schema owner. No direct access from public clients.
  await tx`ALTER TABLE tracer.tracer_state ENABLE ROW LEVEL SECURITY`;
  await tx`ALTER TABLE tracer.tracer_growth_counts ENABLE ROW LEVEL SECURITY`;
  // Plain PostgreSQL fixtures need not have the Supabase roles.
  const roles = await tx`SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')`;
  for (const { rolname } of roles) {
    await tx`REVOKE ALL ON SCHEMA tracer FROM ${tx(rolname)}`;
    await tx`REVOKE ALL ON TABLE tracer.tracer_state, tracer.tracer_growth_counts FROM ${tx(rolname)}`;
  }
  await enforcePrivate(tx);
}

// Provision only a pristine destination. Do not manufacture a default state
// or change privileges for tables already used by a different application.
export async function prepareEmptyTarget(sql) {
  await sql.begin('isolation level repeatable read read write', async tx => {
    await configure(tx, false);
    const [existing] = await tx`SELECT to_regnamespace('tracer') IS NOT NULL AS present`;
    requireSafe(!existing.present, 'schema_already_exists');
    await provision(tx);
    requireSafe(await read(tx, false) === null, 'target_not_empty');
  });
  requireSafe(await readSnapshot(sql, false) === null, 'target_not_empty');
}

async function checkDatabaseSize(tx, incoming) {
  const [row] = await tx`SELECT pg_database_size(current_database()) AS bytes`;
  checkCapacity(Number(row.bytes), incoming);
}

export async function writeSnapshot(sql, archive, freeze, currentSource) {
  requireSafe(freeze === 'acknowledged', 'write_freeze_required');
  validate(archive);
  if (currentSource) matchSource(await readSnapshot(currentSource, true), archive);
  await sql.begin('isolation level repeatable read read write', async tx => {
    await configure(tx, false);
    await provision(tx);
    const current = await read(tx, false);
    if (planInsert(current, archive)) {
      await checkDatabaseSize(tx, archive);
      // Cast from text explicitly. A driver JSON binding on a serialized
      // document would store the entire object as a quoted JSONB string.
      await tx`INSERT INTO tracer.tracer_state (id,state) VALUES (1,${archive.canonical}::text::jsonb)`;
      if (archive.growth.length) {
        await tx`INSERT INTO tracer.tracer_growth_counts (week, version, event, count)
          SELECT week, version, event, count
          FROM jsonb_to_recordset(${JSON.stringify(archive.growth)}::text::jsonb)
          AS g(week date, version text, event text, count integer)`;
      }
    }
    await checkDatabaseSize(tx);
    requireSafe(!planInsert(await read(tx, false), archive), 'write_verification_failed');
  });
  await verify(sql, archive, currentSource);
}

export async function verify(sql, archive, currentSource) {
  requireSafe(!planInsert(await readSnapshot(sql, false), archive), 'target_empty');
  if (currentSource) matchSource(await readSnapshot(currentSource, true), archive);
}
