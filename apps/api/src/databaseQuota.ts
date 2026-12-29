import type { FastifyReply } from "fastify";

const cooldownSeconds = 300;

export class DatabaseQuotaError extends Error {
  constructor(readonly retryAfter: number) {
    super("Database quota exhausted");
  }
}

// Match the provider's quota error narrowly. Authentication failures, broken
// schema, invalid data and unrelated programming errors must stay visible.
export function exhaustedQuota(error: unknown): boolean {
  return error instanceof DatabaseQuotaError || (error instanceof Error &&
    /^(?:PostgresError:\s*)?Your account or project has exceeded the quota(?:\.|$)/i.test(error.message));
}

export function sendQuotaUnavailable(reply: FastifyReply, error: unknown) {
  const seconds = error instanceof DatabaseQuotaError ? error.retryAfter : cooldownSeconds;
  return reply.code(503).header("cache-control", "private, no-store")
    .header("retry-after", String(seconds)).send({ error: "database_quota_exhausted" });
}

// Per database client. No retry loop, timers, or fallback data. After cooldown,
// the next normal authenticated operation can reach the database again.
export class DatabaseQuotaGuard {
  private until = 0;

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const remaining = this.until - Date.now();
    if (remaining > 0) throw new DatabaseQuotaError(Math.min(cooldownSeconds, Math.ceil(remaining / 1000)));
    try {
      return await operation();
    } catch (error) {
      if (!exhaustedQuota(error)) throw error;
      this.until = Date.now() + cooldownSeconds * 1000;
      throw new DatabaseQuotaError(cooldownSeconds);
    }
  }
}
