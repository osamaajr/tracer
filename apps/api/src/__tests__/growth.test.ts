import { afterEach, expect, it } from 'vitest';
import { createTracerServer } from '../tracerServer';
import { loadConfig } from '../config';
import { earliestGrowthWeek } from '../growth';

const token = 'monitor_test_key_'.repeat(3);
const cron = 'scheduler_test_key_'.repeat(3);
const auth = { authorization: 'Bearer ' + token };
const origin = 'chrome-extension://dhefgfndmihnonnclclmmjmgnhidgokm';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

const weekMs = 7 * 86_400_000;
function monday(weeksAgo: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7 - weeksAgo * 7);
  return d.toISOString().slice(0, 10);
}
const week = monday(0);
const version = '0.1.17';
const save = { event: 'first_save', week, version };

async function start(key = token) {
  // Inject requests without listening on a real network interface or opening a database.
  const app = await createTracerServer({
    config: loadConfig({ NODE_ENV: 'production', CRON_SECRET: cron, TRACER_MONITOR_TOKEN: key }),
  });
  cleanup.push(() => app.close());
  return {
    app,
    post: (payload: Record<string, unknown>, headers: Record<string, string> = {}, url = '/api/growth') =>
      app.inject({ method: 'POST', url, payload, headers: { origin, ...headers } }),
    get: (headers: Record<string, string> = auth) =>
      app.inject({ method: 'GET', headers, url: '/api/ops/growth' }),
  };
}

it('counts concurrent events only by UTC installation week, build and milestone', async () => {
  const { get, post, app } = await start();
  expect((await get()).json()).toEqual({ cohorts: [] });
  const events = ['enrol', 'first_save', 'second_save', 'verified_check', 'return_2_7'];
  const reports = await Promise.all([...events, 'enrol', 'first_save'].map(event => post({ ...save, event })));
  for (const r of reports) {
    expect(r.statusCode).toBe(204);
    expect(r.body).toBe('');
    expect(r.headers['cache-control']).toContain('no-store');
  }
  await post({ ...save, week: monday(1), event: 'enrol' });
  const response = await get();
  expect(response.headers['cache-control']).toContain('no-store');
  expect(response.json()).toEqual({ cohorts: [
    { week, version, enrol: 2, first_save: 2, second_save: 1, verified_check: 1, return_2_7: 1 },
    { week: monday(1), version, enrol: 1, first_save: 0, second_save: 0, verified_check: 0, return_2_7: 0 },
  ] });
  expect((await app.inject({ method: 'GET', url: '/api/growth' })).statusCode).toBe(404);
  expect(response.body).not.toContain(token);
});

it('rejects unique dimensions, personal data, oversize bodies and unrecognised milestones without echoing them', async () => {
  const { get, post } = await start();
  for (const update of [
    { event: 'private' }, { url: 'https://example.com/private' }, { version: 'private' },
    { version: '0.1.17.456' }, { customerId: 'private' }, { event: ['first_save'] },
    { week: new Date(Date.parse(week) - 86_400_000).toISOString().slice(0, 10) },
    { week: monday(26) }, { week: monday(-1) }, { week: '2025-02-31' }, { week: week + 'T00:00:00.000Z' },
  ]) {
    const r = await post({ ...save, ...update });
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain('private');
  }
  expect((await post({})).statusCode).toBe(400);
  expect((await post({ ...save, extra: 'a'.repeat(512) })).statusCode).toBe(413);
  expect((await post(save, {}, '/api/growth?x=private')).statusCode).toBe(400);
  for (const header of ['authorization', 'x-tracer-user-id', 'cookie', 'referer']) {
    expect((await post(save, { [header]: 'private' })).statusCode).toBe(400);
  }
  expect((await post(save, { origin: 'https://example.org' })).statusCode).toBe(403);
  expect((await post(save, { origin: 'chrome-extension://' + 'a'.repeat(32) })).statusCode).toBe(403);
  expect((await get()).json()).toEqual({ cohorts: [] });
});

it('accepts exactly the last 26 Monday cohorts and rolls over at midnight UTC', async () => {
  const { post } = await start();
  expect((await post({ ...save, week: monday(25) })).statusCode).toBe(204);
  const startMonday = Date.parse('2026-12-28T00:00:00Z');
  expect(Date.parse(earliestGrowthWeek(startMonday - 1))).toBe(startMonday - 26 * weekMs);
  expect(Date.parse(earliestGrowthWeek(startMonday))).toBe(startMonday - 25 * weekMs);
});

it('limits submissions independently from ordinary production calls', async () => {
  const { post } = await start();
  for (let i = 0; i < 30; i++) expect((await post(save)).statusCode).toBe(204);
  expect((await post(save)).statusCode).toBe(429);
});

it('protects aggregate reporting with a dedicated key', async () => {
  const { get } = await start();
  expect((await get({})).statusCode).toBe(401);
  expect((await get({ authorization: 'Bearer ' + cron })).statusCode).toBe(401);
  expect((await get({ 'x-tracer-user-id': 'a'.repeat(64) })).statusCode).toBe(401);
  for (const disabled of ['', 'short', cron]) {
    expect((await (await start(disabled)).get()).statusCode).toBe(404);
  }
});
