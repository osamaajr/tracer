import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';

export class Stop extends Error {}
export function requireSafe(condition, code) {
  if (!condition) throw new Stop(code);
}

const magic = Buffer.from('TRACER-DB-1\n');
const required = ['products', 'purchases', 'observations', 'opportunities', 'activityEvents', 'monitoringPreferences'];

// The raw JSONB text is the data to transfer. Parsing here is for inspection
// only. Never re-serialize the parsed state, even deeply nested unknown fields
// may contain integers beyond Number.MAX_SAFE_INTEGER.
export function unwrap(raw) {
  requireSafe(typeof raw === 'string', 'invalid_state');
  let text = raw;
  let layers = 0;
  let parsed;
  for (;;) {
    try { parsed = JSON.parse(text); } catch { throw new Stop('invalid_state'); }
    if (typeof parsed !== 'string') break;
    requireSafe(++layers <= 16, 'legacy_depth_limit');
    text = parsed;
  }
  requireSafe(parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
    required.every(key => Array.isArray(parsed[key])) &&
    (!Object.hasOwn(parsed, 'savedWatches') || Array.isArray(parsed.savedWatches)), 'invalid_state');
  return { text, layers };
}

export function validate(snapshot) {
  requireSafe(snapshot?.format === 1 && Array.isArray(snapshot.growth) &&
    typeof snapshot.growthPresent === 'boolean' &&
    (snapshot.growthPresent || !snapshot.growth.length), 'invalid_snapshot');
  const { layers } = unwrap(snapshot.raw);
  // canonical is PostgreSQL JSONB output, not JavaScript's rounded numbers.
  requireSafe(unwrap(snapshot.canonical).layers === 0 &&
    (layers > 0 || snapshot.raw === snapshot.canonical), 'unexpected_state_shape');
  const keys = new Set();
  for (const row of snapshot.growth) {
    requireSafe(row && Object.keys(row).length === 4 && typeof row.week === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.week) && typeof row.version === 'string' &&
      typeof row.event === 'string' && Number.isInteger(row.count) && row.count > 0 &&
      row.count <= 2147483647, 'invalid_growth');
    const key = JSON.stringify([row.week, row.version, row.event]);
    requireSafe(!keys.has(key), 'duplicate_growth');
    keys.add(key);
  }
  return snapshot;
}

// Only fixed aggregate fields leave the inspection process. Never include
// product names, URLs, user IDs or unknown state fields in the report.
export function inventory(snapshot) {
  const state = JSON.parse(snapshot.canonical);
  return {
    stateBytes: Buffer.byteLength(snapshot.canonical),
    growthRows: snapshot.growth.length,
    ...Object.fromEntries([...required, 'savedWatches'].map(key => [key, state[key]?.length ?? 0])),
  };
}

// Budget for a second copy of the document during updates, growth indexes
// and 50 MB of additional headroom below the 500 MB project limit.
export function checkCapacity(currentBytes, incoming = null) {
  const reserved = incoming ? 2 * Buffer.byteLength(incoming.canonical) + 512 * incoming.growth.length : 0;
  requireSafe(Number.isSafeInteger(currentBytes) && currentBytes >= 0 &&
    currentBytes + reserved <= 450_000_000, 'free_capacity_check_failed');
}

// Postgres returns the canonical state as JSONB text. The growth query uses a
// fixed projection, C collation and primary key order in both databases.
export function sameContents(a, b) {
  return a.canonical === b.canonical && JSON.stringify(a.growth) === JSON.stringify(b.growth);
}
export function matchSource(current, archive) {
  requireSafe(sameContents(current, archive) && current.raw === archive.raw &&
    current.growthPresent === archive.growthPresent, 'source_changed');
}
export function planInsert(existing, archive) {
  if (!existing) return true;
  requireSafe(sameContents(existing, archive) && existing.raw === archive.canonical, 'target_differs');
  return false;
}

function keyBytes(hex) {
  requireSafe(typeof hex === 'string' && /^[a-f0-9]{64}$/i.test(hex), 'backup_key_required');
  return Buffer.from(hex, 'hex');
}

export function seal(snapshot, hex) {
  validate(snapshot);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(hex), nonce);
  cipher.setAAD(magic);
  const body = cipher.update(JSON.stringify(snapshot), 'utf8');
  return Buffer.concat([magic, nonce, body, cipher.final(), cipher.getAuthTag()]);
}
export function unseal(data, hex) {
  const key = keyBytes(hex);
  requireSafe(data.length > magic.length + 28 && data.subarray(0, magic.length).equals(magic), 'invalid_archive');
  const start = magic.length + 12;
  let result;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(magic.length, start));
    decipher.setAAD(magic);
    decipher.setAuthTag(data.subarray(-16));
    const bytes = Buffer.concat([decipher.update(data.subarray(start, -16)), decipher.final()]);
    result = JSON.parse(bytes.toString('utf8'));
  } catch { throw new Stop('archive_authentication_failed'); }
  return validate(result);
}

async function checkPath(path) {
  requireSafe(path && isAbsolute(path), 'absolute_backup_path_required');
  const parent = await fs.lstat(dirname(path));
  requireSafe(parent.isDirectory() && !(parent.mode & 0o077), 'private_backup_directory_required');
}
export async function loadBackup(path, hex) {
  await checkPath(path);
  const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    requireSafe(stat.isFile() && !(stat.mode & 0o077), 'private_backup_file_required');
    return unseal(await handle.readFile(), hex);
  } finally { await handle.close(); }
}
export async function writeBackup(path, hex, snapshot) {
  await checkPath(path);
  const bytes = seal(snapshot, hex);
  const handle = await fs.open(path, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally { await handle.close(); }
  matchSource(await loadBackup(path, hex), snapshot);
}
