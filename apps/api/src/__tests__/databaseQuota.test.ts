import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import { createTracerServer } from '../tracerServer';
import { emptyStore } from '../repositories/fileStore';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('postgres', () => ({
  default: () => Object.assign(query, {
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
  for (const url of ['/api/dashboard', '/api/extension/sync', '/api/dashboard']) {
    query.mockClear();
    const r = await app.inject({ method: 'GET', url, headers });
    expect(r.statusCode).toBe(200);
    expect(query.mock.calls.filter(([sql]) => /SELECT state FROM tracer_state/.test(sql[0]))).toHaveLength(1);
  }
});
