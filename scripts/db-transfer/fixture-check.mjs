import { Buffer } from 'node:buffer';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBackup, writeBackup, inventory, checkCapacity, matchSource, planInsert, seal, unseal, unwrap, validate } from './backup.mjs';
import { configure, connectionOptions, writeSnapshot } from './database.mjs';

const key = randomBytes(32).toString('hex');
const canonical = '{"products":[],"purchases":[],"observations":[],"opportunities":[],"activityEvents":[],"monitoringPreferences":[],"future":{"value":900719925474099311234567890,"label":"synthetic"}}';
const record = { format:1, raw:JSON.stringify(JSON.stringify(canonical)), canonical, growthPresent:true,
  growth:[{ week:'2026-12-28',version:'0.1.17',event:'future_event',count:3 }] };
const normalized = { ...record, raw:canonical };

test('retains exact opaque JSONB text, arbitrary growth events and optional legacy fields', () => {
  assert.equal(unwrap(record.raw).text, canonical);
  assert.equal(unwrap(record.raw).layers, 2);
  assert.equal(unwrap(normalized.raw).layers, 0);
  assert.equal(unwrap(canonical.replace('"future"', '"savedWatches":[],"future"')).layers, 0);
  assert.doesNotThrow(() => validate({ ...record, growthPresent:false, growth:[] }));
  assert.doesNotThrow(() => matchSource(unseal(seal(record,key),key), record));
});

test('reports only aggregate sizes and refuses a transfer outside the free storage budget', () => {
  const counts = inventory(record);
  assert.equal(counts.growthRows, 1);
  assert.equal(counts.savedWatches, 0);
  assert.equal(counts.stateBytes, Buffer.byteLength(canonical));
  assert.doesNotMatch(JSON.stringify(counts), /future|synthetic|890|2026/);
  assert.doesNotThrow(() => checkCapacity(11_000_000,record));
  for (const size of [-1,NaN,Infinity,449_999_999,500_000_000]) {
    assert.throws(() => checkCapacity(size,record), /free_capacity_check_failed/);
  }
  assert.throws(() => checkCapacity(450_000_001), /free_capacity_check_failed/);
});

test('rejects malformed state, invalid growth and duplicates', () => {
  for (const raw of ['null','{}','[]','not-json',JSON.stringify('invalid'),canonical.replace('"products":[]','"products":{}')]) {
    assert.throws(() => unwrap(raw), /invalid_state/);
  }
  assert.throws(() => validate({...record,growthPresent:false}), /invalid_snapshot/);
  assert.throws(() => validate({...record,growth:[...record.growth,...record.growth]}), /duplicate_growth/);
  assert.throws(() => validate({...record,growth:[{...record.growth[0],count:-1}]}), /invalid_growth/);
});

test('refuses stale source or different target and permits only a matching target or blank insert', () => {
  assert.equal(planInsert(null,record), true);
  assert.equal(planInsert(normalized,record), false);
  assert.throws(() => planInsert({...normalized,growth:[]},record), /target_differs/);
  assert.throws(() => planInsert({...normalized,canonical:canonical.replace('890','891')},record), /target_differs/);
  assert.throws(() => matchSource(normalized,record), /source_changed/);
  assert.throws(() => matchSource({...record,growth:[]},record), /source_changed/);
});

test('authenticated encrypted archives reject alteration, truncation and incorrect keys', () => {
  const bytes = seal(record,key);
  assert.equal(bytes.includes('synthetic'),false);
  assert.equal(bytes.equals(seal(record,key)),false);
  assert.throws(()=>unseal(bytes,randomBytes(32).toString('hex')), /authentication_failed/);
  assert.throws(()=>unseal(bytes.subarray(0,-8),key), /authentication_failed/);
  bytes[50] ^= 1;
  assert.throws(()=>unseal(bytes,key), /authentication_failed/);
});

test('exclusive private archive write and offline restore check', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(),'tracer-synthetic-test-'));
  const path = join(dir, 'fixture.enc');
  try {
    await writeBackup(path,key,record);
    assert.equal((await fs.stat(path)).mode & 0o077,0);
    await assert.rejects(writeBackup(path,key,record),{code:'EEXIST'});
    matchSource(await loadBackup(path,key),record);
  } finally {
    await fs.unlink(path);
    await fs.rmdir(dir);
  }
});

test('connection settings require verified TLS except explicit numeric loopback fixtures', () => {
  const testURL = 'postgres://test:example@db.invalid/app?sslmode=disable';
  assert.equal(connectionOptions(testURL).ssl.rejectUnauthorized,true);
  assert.throws(()=>connectionOptions(testURL,true),/invalid_database_endpoint/);
  const fixture = 'postgres://test@127.0.0.1/tracer_fixture';
  assert.equal(connectionOptions(fixture,true).ssl,false);
  assert.throws(()=>connectionOptions(fixture),/invalid_database_endpoint/);
  assert.throws(()=>connectionOptions('postgres://user:example@127.0.0.1,db.invalid/test',true));
});

test('source mode is checked inside the transaction and absent freeze fails before connection', async () => {
  const tx = async () => [{ access:'off',isolation:'repeatable read' }];
  await assert.rejects(configure(tx,true), /transaction_mode/);
  await assert.rejects(writeSnapshot(null,record,undefined), /write_freeze_required/);
});
