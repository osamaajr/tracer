import { afterEach, expect, it, vi } from 'vitest';
import { emptyStore } from '../repositories/fileStore';
import { PostgresTracerRepository } from '../repositories/postgresTracerRepository';

// Keep identifiers separate from data bindings, as postgres.js does.
const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('postgres', () => ({
  default: () => {
    function sql(parts: string | TemplateStringsArray, ...args: unknown[]) {
      if (typeof parts === 'string') return { identifier: parts };
      const bindings: unknown[] = [];
      const query = parts.reduce((text, segment, i) => {
        const arg = args[i - 1];
        const token = arg && typeof arg === 'object' && 'identifier' in arg
          ? String(arg.identifier) : '$' + bindings.push(arg);
        return text + token + segment;
      });
      return run(query, bindings);
    }
    return Object.assign(sql, {
      begin: (fn: (transaction: typeof sql) => Promise<unknown>) => fn(sql),
      json: (data: unknown) => data,
      end: async () => undefined,
    });
  },
}));

const repository = () => new PostgresTracerRepository('postgres://test.invalid/test', true);
const userId = 'anon_fixture';
const now = '2026-12-29T00:00:00.000Z';
afterEach(() => { run.mockReset(); });

it('binds the user and purchase together, never returning a mutable projection', async () => {
  const db = repository();
  const id = 'purchase_fixture';
  run.mockResolvedValue([{ state: { ...emptyStore, purchases: [{ userId, id }] } }]);
  const view = await db.snapshot(userId, 'history', id);
  const first = await view.listPurchasesForUser(userId);
  first[0]!.id = 'changed';
  expect(await view.listPurchasesForUser(userId)).toEqual([{userId, id}]);
  expect(await view.listPurchasesForUser('another')).toEqual([]);
  expect(run).toHaveBeenCalledTimes(1);
  const [sql, bindings] = run.mock.calls[0]!;
  expect(bindings).toEqual([userId, 'history', id]);
  expect(sql).toContain('FROM tracer.tracer_state WHERE id = 1');
  expect(sql).not.toContain(userId);
  expect(sql).not.toContain(id);
  expect(sql).not.toMatch(/SELECT state FROM|FOR UPDATE|CREATE TABLE|INSERT INTO/);
  expect(sql).toContain("p.item -> 'userId' = to_jsonb(r.uid)");
  expect(sql).toContain("p.item -> 'id' = to_jsonb(r.target)");
  expect(sql).toContain("o.item -> 'productId' IN (SELECT item -> 'productId' FROM owned)");
  expect(sql).toContain("e.item -> 'userId' = to_jsonb(r.uid)");
  expect(sql).toContain("e.item -> 'purchaseId' IN (SELECT item -> 'id' FROM owned)");
  await db.close();
});

it('rejects an unscoped read before touching the database', async () => {
  const db = repository();
  await expect(db.snapshot('', 'sync')).rejects.toThrow('Missing snapshot scope');
  await expect(db.snapshot(userId, 'history')).rejects.toThrow('Missing snapshot scope');
  expect(run).not.toHaveBeenCalled();
  await db.close();
});

it.each([
  { label: 'missing row', rows: [] },
  { label: 'incomplete object', rows: [{ state: { purchases: [] } }] },
  { label: 'invalid saved watches', rows: [{ state: { ...emptyStore, savedWatches: {} } }] },
])('never seeds, replaces or returns empty data for $label in a private schema', async ({ rows }) => {
  const db = repository();
  run.mockResolvedValue(rows);
  await expect(db.snapshot(userId, 'dashboard')).rejects.toThrow('Invalid Tracer database state');
  await expect(db.getMonitoringPreference(userId)).rejects.toThrow('Invalid Tracer database state');
  await expect(db.setMonitoringEnabled(userId, false, now)).rejects.toThrow('Invalid Tracer database state');
  expect(run).toHaveBeenCalledTimes(3);
  for (const [sql] of run.mock.calls) {
    expect(sql).toContain('FROM tracer.tracer_state WHERE id = 1');
    expect(sql).not.toMatch(/CREATE TABLE|INSERT INTO|UPDATE tracer|pg_advisory/);
  }
  await db.close();
});

it('uses a full locked row for a mutation and preserves unrelated data and legacy JSON', async () => {
  const db = repository();
  const previous = { ...emptyStore, savedWatches: [{ userId: 'other', id: 'lamp' }], futureField: [42] };
  run.mockResolvedValueOnce([{ state: JSON.stringify(previous) }]).mockResolvedValueOnce([]);
  await db.setMonitoringEnabled(userId, false, now);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[0]![0]).toContain('FROM tracer.tracer_state WHERE id = 1 FOR UPDATE');
  expect(run.mock.calls[1]![0]).toContain('UPDATE tracer.tracer_state SET state = $1::jsonb WHERE id = 1');
  expect(run.mock.calls[1]![1]).toEqual([{
    ...previous, monitoringPreferences: [{userId, enabled:false, updatedAt:now}],
  }]);
  await db.close();
});

it('aborts a locked write before an unknown high-precision value would change', async () => {
  const db = repository();
  const raw = JSON.stringify({...emptyStore, future: 'replace'}).replace('"replace"', '90071992547409931234567890');
  run.mockResolvedValueOnce([{state:raw}]);
  await expect(db.setMonitoringEnabled(userId, true, now)).rejects.toThrow('cannot be preserved');
  expect(run).toHaveBeenCalledTimes(1);
  await db.close();
});

it('uses only the private report table with no auto-provisioning on Supabase', async () => {
  const db = repository();
  run.mockResolvedValue([]);
  await db.growth.counts();
  await db.growth.increment({ event: 'enrol', week: '2026-12-28', version:'0.1.17' });
  expect(run).toHaveBeenCalledTimes(2);
  for (const [sql] of run.mock.calls) {
    expect(sql).toContain('tracer.tracer_growth_counts');
    expect(sql).not.toMatch(/CREATE TABLE|INSERT INTO tracer_growth_counts|pg_advisory/);
  }
  await db.close();
});

it('returns only a flag on idle watch polls and skips locking and transferring state', async () => {
  const db = repository();
  run.mockResolvedValueOnce([{pending:false}]);
  expect(await db.claimSavedWatches(now,6)).toEqual([]);
  expect(run).toHaveBeenCalledTimes(1);
  const [sql] = run.mock.calls[0]!;
  expect(sql).toContain('AS pending FROM stored');
  expect(sql).not.toMatch(/FOR UPDATE|UPDATE tracer|INSERT INTO/);
  await db.close();
});
