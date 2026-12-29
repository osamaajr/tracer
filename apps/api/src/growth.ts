import { exhaustedQuota, sendQuotaUnavailable } from "./databaseQuota";
import { timingSafeEqual } from 'node:crypto';
import type { ApiConfig } from './config';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

// Add versions here before shipping them. Never let a client supply an arbitrary
// string or identifier as a reporting dimension.
const releases = ['0.1.17'] as const;
const events = ['enrol', 'first_save', 'second_save', 'verified_check', 'return_2_7'] as const;
const weekMs = 7 * 86_400_000;
const extensionOrigin = 'chrome-extension://dhefgfndmihnonnclclmmjmgnhidgokm';

export function earliestGrowthWeek(now = Date.now()) {
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return new Date(monday.getTime() - 25 * weekMs).toISOString().slice(0, 10);
}

const milestone = z.strictObject({
  event: z.enum(events),
  week: z.iso.date().refine(week => new Date(week).getUTCDay() === 1 &&
    week >= earliestGrowthWeek() && Date.parse(week) <= Date.now()),
  version: z.enum(releases),
});

export type Milestone = z.infer<typeof milestone>;
export type GrowthCount = Milestone & { count: number };
export interface GrowthStore {
  increment(m: Milestone): Promise<void>;
  counts(): Promise<GrowthCount[]>;
}

// Local development and tests use process-local counters. Never touch the file
// containing private purchase state, even when a test injects a repository.
export function memoryGrowthStore(): GrowthStore {
  const counters = new Map<string, GrowthCount>();
  return {
    async increment(m) {
      const id = [m.week, m.version, m.event].join('/');
      counters.set(id, { ...m, count: (counters.get(id)?.count ?? 0) + 1 });
    },
    async counts() {
      return [...counters.values()].filter(row => row.week >= earliestGrowthWeek());
    },
  };
}

export function growthReport(rows: GrowthCount[]) {
  const groups = new Map<string, Pick<Milestone, 'week' | 'version'> & Record<Milestone['event'], number>>();
  for (const { week, version, event, count } of rows) {
    const key = week + '/' + version;
    const group = groups.get(key) ?? {
      week, version, enrol: 0, first_save: 0, second_save: 0, verified_check: 0, return_2_7: 0,
    };
    group[event] = count;
    groups.set(key, group);
  }
  const cohorts = Array.from(groups.values()).sort((a, b) =>
    b.week.localeCompare(a.week) || b.version.localeCompare(a.version));
  return { cohorts };
}

// This endpoint intentionally has no installation authentication. The extension
// enforces once-per-milestone locally. Totals are directional, never a billable
// metric or an exact unique-user count. The origin check limits browser senders.
export function registerGrowth(app: FastifyInstance, store: GrowthStore, config: ApiConfig) {
  app.post('/api/growth', {
    bodyLimit: 256,
    logLevel: 'silent',
    // Malformed bodies must not reach the general application error logger.
    errorHandler(error, _request, reply) {
      return reply.code(error.statusCode === 413 ? 413 : 400).send({ error: 'invalid_milestone' });
    },
  }, async (request, reply) => {
    const { origin, authorization, cookie, referer } = request.headers;
    if (origin && origin !== extensionOrigin && !(config.enableDevAuth && /^chrome-extension:\/\/[a-p]{32}$/.test(origin))) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const result = milestone.safeParse(request.body);
    if (!result.success || authorization || cookie || referer || request.headers['x-tracer-user-id'] ||
        request.url.includes('?')) {
      return reply.code(400).send({ error: 'invalid_milestone' });
    }
    try {
      await store.increment(result.data);
      return reply.code(204).send();
    } catch (error) {
      if (exhaustedQuota(error)) return sendQuotaUnavailable(reply, error);
      return reply.code(503).send({ error: 'growth_unavailable' });
    }
  });

  // No dev bypass and no scheduler or installation credentials on the read route.
  const token = config.monitorToken;
  if (!token || !/^[a-zA-Z0-9_-]{32,128}$/.test(token) || token === config.cronSecret) return;
  const expected = Buffer.from('Bearer ' + token);
  app.get('/api/ops/growth', { logLevel: 'silent' }, async (request, reply) => {
    const auth = Buffer.from(request.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      return reply.code(401).send({ error: 'authentication_required' });
    }
    try {
      return growthReport(await store.counts());
    } catch (error) {
      if (exhaustedQuota(error)) return sendQuotaUnavailable(reply, error);
      return reply.code(503).send({ error: 'growth_unavailable' });
    }
  });
}
