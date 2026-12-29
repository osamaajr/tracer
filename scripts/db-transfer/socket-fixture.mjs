// Run only on a dedicated disposable pair of local PostgreSQL databases.
// Deliberately does not accept either production URL or a TCP hostname.
import postgres from 'postgres';
import process from 'node:process';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { matchSource, requireSafe, seal, unseal, Stop } from './backup.mjs';
import { readSnapshot, verify, writeSnapshot } from './database.mjs';

async function run() {
  const dir = process.env.TRACER_FIXTURE_SOCKET;
  const port = Number(process.env.TRACER_FIXTURE_PORT || 5432);
  requireSafe(dir && isAbsolute(dir) && Number.isInteger(port) && port>0 && port<65536, 'fixture_socket_required');
  const path = join(dir, '.s.PGSQL.'+port);
  requireSafe((await lstat(path)).isSocket(), 'fixture_socket_required');
  const connect = database => postgres({ path, port, host: dir, database, username:'fixture', password:'',
    ssl:false, max:1, prepare:false, debug:false, fetch_types:false, onnotice:()=>{}, connect_timeout:5 });
  const src = connect('transfer_src');
  const dst = connect('transfer_dst');
  try {
    for (const [sql, database] of [[src,'transfer_src'], [dst,'transfer_dst']]) {
      const [r] = await sql`SELECT inet_server_addr() IS NULL AND current_user='fixture'
        AND current_database()=${database} AS ok`;
      requireSafe(r.ok, 'untrusted_fixture');
    }
    const text = '{"products":[],"purchases":[],"opportunities":[],"observations":[],"activityEvents":[],"monitoringPreferences":[],"savedWatches":[],"future":{"opaque":90071992547409931234567890}}';
    const wrapped = JSON.stringify(JSON.stringify(text));
    // Synthetic setup only. Never update or replace any existing rows.
    await src`CREATE TABLE IF NOT EXISTS public.tracer_state (id integer PRIMARY KEY CHECK (id=1), state jsonb NOT NULL)`;
    await src`INSERT INTO public.tracer_state VALUES (1,${wrapped}::text::jsonb) ON CONFLICT DO NOTHING`;
    const initial = await readSnapshot(src,true);
    requireSafe(initial.raw===wrapped && initial.canonical.includes('90071992547409931234567890'), 'unexpected_fixture_state');
    if (!initial.growthPresent) {
      requireSafe(initial.growth.length===0,'growth_not_empty');
      await src`CREATE TABLE public.tracer_growth_counts (week date NOT NULL, version varchar(24) NOT NULL,
        event varchar(20) NOT NULL, count integer NOT NULL CHECK (count>0), PRIMARY KEY (week,version,event))`;
    }
    await src`INSERT INTO public.tracer_growth_counts VALUES
      ('2026-12-28','0.1.17','enrol',3),('2026-12-28','0.1.17','first_save',2) ON CONFLICT DO NOTHING`;
    const snapshot = await readSnapshot(src,true);
    requireSafe(snapshot.growth.length===2,'unexpected_fixture_growth');
    const key = randomBytes(32).toString('hex');
    const archive = unseal(seal(snapshot,key),key);
    await writeSnapshot(dst,archive,'acknowledged',src);
    await writeSnapshot(dst,archive,'acknowledged');
    for (const [bad,source,reason] of [
      [{...archive,growth:[]},src,'source_changed'],
      [{...archive,growth:[]},undefined,'target_differs'],
    ]) {
      let blocked = false;
      try { await writeSnapshot(dst,bad,'acknowledged',source); }
      catch (e) { if (!(e instanceof Stop) || e.message!==reason) throw e; blocked=true; }
      requireSafe(blocked,'unexpected_overwrite');
    }
    await verify(dst,archive,src);
    const restored = await readSnapshot(dst,false);
    const privateArchive = unseal(seal(restored,key),key);
    matchSource(await readSnapshot(dst,false),privateArchive);
    requireSafe(restored.raw===snapshot.canonical && restored.growth.length===2, 'restore_mismatch');
  } finally {
    await Promise.all([src.end({timeout:5}),dst.end({timeout:5})]);
  }
}

try {
  await run();
  process.stdout.write('Socket-only fixture passed.\n');
} catch (e) {
  const label = e instanceof Stop ? e.message : /^[A-Z0-9_]{2,25}$/.test(e.code) ? e.code : 'stage_failed';
  process.stderr.write('Socket fixture failed: ' + label + '.\n');
  process.exitCode=1;
}
