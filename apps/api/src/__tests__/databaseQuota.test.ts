import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import { createTracerServer } from '../tracerServer';
import { clone, emptyStore, type StoreState } from '../repositories/fileStore';
import { PostgresTracerRepository } from '../repositories/postgresTracerRepository';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('postgres', () => ({
  default: () => Object.assign((sql: TemplateStringsArray | string, ...values: unknown[]) =>
    typeof sql === 'string' ? sql : query(sql, ...values), {
    begin: (fn: (sql: typeof query) => Promise<unknown>) => fn(query),
    json: (value: unknown) => value,
    end: async () => undefined,
  }),
}));

const key = 'separate_report_key_'.repeat(3);
const cronKey = 'cron_secret';
const headers = { 'x-tracer-user-id': 'a'.repeat(64) };
const quota = new Error('Your account or project has exceeded the quota. Upgrade your plan to increase limits.');
quota.name = 'PostgresError';
const cleanup: Array<() => Promise<void>> = [];
const start = async () => {
  const app = await createTracerServer({
    config: loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://test.invalid/test',
      TRACER_MONITOR_TOKEN: key,
      CRON_SECRET: cronKey,
    }),
  });
  cleanup.push(() => app.close());
  return app;
};

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  query.mockReset();
  vi.restoreAllMocks();
});

it('starts without a DB query, keeps authentication and throttles the exhausted client with no retries', async () => {
  const app = await start();
  const now = Date.parse('2026-12-29T08:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  query.mockRejectedValueOnce(quota);
  expect(query).not.toHaveBeenCalled();
  const health = await app.inject({ method: 'GET', url: '/health' });
  expect(health.statusCode).toBe(503);
  expect(health.headers['retry-after']).toBe('300');
  expect(health.headers['cache-control']).toContain('no-store');
  expect(health.json()).toEqual({ error: 'database_quota_exhausted' });
  expect(query).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(now + 61_000);
  for (const url of ['/api/extension/sync', '/api/dashboard', '/api/settings', '/api/saved-watchlist']) {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    const r = await app.inject({ method: 'GET', url, headers });
    expect(r.statusCode).toBe(503);
    expect(r.headers['retry-after']).toBe('239');
  }
  for (const [url, token] of [['/api/cron/saved', cronKey], ['/api/cron/monitor', cronKey], ['/api/ops/growth', key]] as const) {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer ' + token } })).statusCode).toBe(503);
  }
  const growth = await app.inject({ method: 'POST', url: '/api/growth',
    headers: { origin: 'chrome-extension://dhefgfndmihnonnclclmmjmgnhidgokm' },
    payload: { event: 'enrol', week: '2026-12-28', version: '0.1.17' },
  });
  expect(growth.statusCode).toBe(503);
  expect(growth.headers['retry-after']).toBe('239');
  const write = await app.inject({ method: 'PUT', url: '/api/saved-watchlist', headers,
    payload: { items: [], monitoringEnabled: false } });
  expect(write.statusCode).toBe(503);
  expect(query).toHaveBeenCalledTimes(1);

  clock.mockReturnValue(now + 300_000);
  query.mockResolvedValueOnce([{ healthy: true }]);
  expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  expect(query).toHaveBeenCalledTimes(2);
});

it('surfaces quota failures on initial read and avoids a second initialization', async () => {
  const app = await start();
  query.mockRejectedValueOnce(quota);
  const sync = await app.inject({ method: 'GET', url: '/api/extension/sync', headers });
  expect(sync.statusCode).toBe(503);
  expect(sync.headers['retry-after']).toBe('300');
  expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(503);
  expect(query).toHaveBeenCalledTimes(1);
});

it('does not hide malformed state or treat unrelated failures as quota exhaustion', async () => {
  const app = await start();
  query.mockResolvedValueOnce([{ healthy: false }]).mockRejectedValueOnce(new Error('malformed data'));
  for (let i = 0; i < 2; i++) {
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(500);
    expect(health.headers['retry-after']).toBeUndefined();
  }
  expect(query).toHaveBeenCalledTimes(2);
});

it('uses one independent data snapshot per authorised dashboard or sync request', async () => {
  const app = await start();
  query.mockResolvedValue([{ state: emptyStore }]);
  for (const [url, scope, target] of [
    ['/api/dashboard','dashboard',null],
    ['/api/extension/sync','sync',null],
    ['/api/purchases/pur_test/price-history','history','pur_test'],
    ['/api/dashboard','dashboard',null],
  ] as const) {
    query.mockClear();
    const r = await app.inject({ method: 'GET', url, headers });
    expect(r.statusCode).toBe(target ? 404 : 200);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, ...bindings] = query.mock.calls[0]!;
    expect(sql.join('?')).toContain('SELECT jsonb_build_object');
    expect(bindings).toEqual([expect.stringMatching(/^anon_[a-f0-9]{64}$/), scope, target, 'tracer_state']);
  }
});

const watch = {
  id: 'desk-lamp', name: 'Desk lamp', retailer: 'Example', retailerId: 'store_example-com',
  canonicalUrl: 'https://example.com/products/lamp', savedAt: '2026-12-27T01:00:00.000Z',
  savedPrice: { amountMinor: 2800, currency: 'GBP' }, status: 'saved' as const,
};

function mockState() {
  let state = clone(emptyStore);
  query.mockImplementation(async (sql: TemplateStringsArray, table: string, value?: StoreState) => {
    if (/AS pending FROM stored/.test(sql.join('?'))) return [{pending:true}];
    if (table === 'tracer_state' && /FOR UPDATE/.test(sql.join('?'))) return [{state: JSON.stringify(state)}];
    if (table === 'tracer_state' && /SELECT state FROM/.test(sql[0]!)) return [{ state: clone(state) }];
    if (table === 'tracer_state' && /UPDATE .* SET state/.test(sql.join('?'))) state = clone(value!);
    return [];
  });
  return {
    state: () => state,
    locks: () => query.mock.calls.filter(([sql]) => /FOR UPDATE/.test(sql.join('?'))).length,
    writes: () => query.mock.calls.filter(([sql]) => /UPDATE .* SET state/.test(sql.join('?'))).length,
  };
}

it('commits saved watches and preference with one locked state write and exposes attempt time only', async () => {
  const db = mockState();
  const app = await start();
  const url = '/api/saved-watchlist';
  const put = (monitoringEnabled: boolean) => app.inject({
    method: 'PUT', url, headers, payload: { items: monitoringEnabled ? [watch] : [], monitoringEnabled },
  });
  expect((await put(true)).statusCode).toBe(200);
  expect([db.locks(), db.writes()]).toEqual([1, 1]);
  const stored = db.state().savedWatches[0]!;
  expect(db.state().monitoringPreferences).toEqual([
    { userId: stored.userId, enabled: true, updatedAt: stored.lastSyncedAt },
  ]);

  const lastAttemptedAt = '2026-12-28T10:00:00.000Z';
  Object.assign(stored, { lastAttemptedAt, monitoringStatus: 'unavailable' });
  for (const response of [await app.inject({ method: 'GET', url, headers }), await put(true)]) {
    const item = response.json().items[0];
    expect(item).toMatchObject({ id: watch.id, lastAttemptedAt, monitoringStatus: 'unavailable' });
    expect(item).not.toHaveProperty('userId');
    expect(item).not.toHaveProperty('lastSyncedAt');
  }
  query.mockClear();
  expect((await put(false)).statusCode).toBe(200);
  expect([db.locks(), db.writes()]).toEqual([1, 1]);
  expect(db.state().savedWatches).toEqual([]);
  expect(db.state().monitoringPreferences).toMatchObject([{ userId: stored.userId, enabled: false }]);
});

it('preserves an omitted preference and skips idle JSON updates without skipping claims or expiry', async () => {
  const db = mockState();
  const store = new PostgresTracerRepository('postgres://test.invalid/test');
  cleanup.push(() => store.close());
  await store.setMonitoringEnabled('test', false, watch.savedAt);
  await store.replaceSavedWatches('test', [watch]);
  expect(db.state().monitoringPreferences).toEqual([{ userId: 'test', enabled: false, updatedAt: watch.savedAt }]);
  const synced = Date.parse(db.state().savedWatches[0]!.lastSyncedAt!);
  const at = (hours: number) => new Date(synced + hours * 3_600_000).toISOString();
  query.mockClear();
  expect(await store.claimSavedWatches(at(0), 6)).toEqual([]);
  expect([db.locks(), db.writes()]).toEqual([1, 0]);

  await store.setMonitoringEnabled('test', true, at(1));
  query.mockClear();
  expect(await store.claimSavedWatches(at(1), 6)).toMatchObject([{ id: watch.id, lastAttemptedAt: at(1) }]);
  expect(await store.claimSavedWatches(at(2), 6)).toEqual([]);
  expect([db.locks(), db.writes()]).toEqual([2, 1]);
  expect(await store.claimSavedWatches(at(25), 6)).toHaveLength(1);
  expect(await store.claimSavedWatches(at(45 * 24), 6)).toEqual([]);
  expect(db.state().savedWatches).toEqual([]);
  expect([db.locks(), db.writes()]).toEqual([4, 3]);
});
