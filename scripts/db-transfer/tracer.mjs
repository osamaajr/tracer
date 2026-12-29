import process from 'node:process';
import postgres from 'postgres';
import { loadBackup, writeBackup, inventory, requireSafe, Stop } from './backup.mjs';
import { prepareEmptyTarget, connectionOptions, readSnapshot, verify, writeSnapshot } from './database.mjs';

async function run() {
  const {
    TRACER_SOURCE_URL: from, TRACER_TARGET_URL: to,
    TRACER_BACKUP_KEY: key, TRACER_BACKUP_PATH: path,
    TRACER_WRITE_FREEZE: freeze, TRACER_LOCAL_FIXTURE: fixture,
  } = process.env;
  const mode = process.argv[2];
  requireSafe(process.argv.length === 3 &&
    ['prepare','inspect','export','export-private','check','copy','verify','restore'].includes(mode), 'invalid_command');
  const mutating = mode === 'copy' || mode === 'restore';
  requireSafe(!mutating || freeze === 'acknowledged', 'write_freeze_required');
  const local = fixture === 'loopback-only';
  const clients = [];
  function connect(uri) {
    requireSafe(uri, 'missing_connection');
    const client = postgres(connectionOptions(uri, local));
    clients.push(client);
    return client;
  }
  try {
    if (mode === 'prepare') {
      requireSafe(!from && to, 'target_only_required');
      return await prepareEmptyTarget(connect(to));
    }
    if (mode === 'export-private') {
      requireSafe(!from && to, 'target_only_required');
      const snapshot = await readSnapshot(connect(to), false);
      requireSafe(snapshot, 'target_empty');
      return await writeBackup(path, key, snapshot);
    }
    if (mode === 'inspect' || mode === 'export') {
      const snapshot = await readSnapshot(connect(from), true);
      if (mode === 'inspect') process.stdout.write(JSON.stringify(inventory(snapshot)) + '\n');
      if (mode === 'export') await writeBackup(path, key, snapshot);
      return;
    }
    const archive = await loadBackup(path, key);
    if (mode === 'check') return;
    const source = mode === 'restore' ? undefined : connect(from);
    const target = connect(to);
    if (mode === 'verify') await verify(target, archive, source);
    else await writeSnapshot(target, archive, freeze, source);
  } finally {
    await Promise.all(clients.map(client => client.end({ timeout: 5 })));
  }
}

try {
  await run();
  process.stdout.write('Tracer transfer stage verified.\n');
} catch (error) {
  // Database errors may include credentials, parameters, file paths and
  // customer data. Only controlled error labels ever reach the console.
  const reason = error instanceof Stop ? error.message : 'stage_failed';
  process.stderr.write('Tracer transfer halted: ' + reason + '. Do not cut over.\n');
  process.exitCode = 1;
}
