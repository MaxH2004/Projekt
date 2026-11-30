import { Inject, Injectable } from "@nestjs/common";
import { withIdentity } from "@hv/db";
import type pg from "pg";
import { ApiError } from "./api-error.js";
import { PG_POOL } from "./tokens.js";

/** Attempts allowed per client address and window. */
export interface Limit {
  readonly max: number;
  readonly windowMs: number;
}

export const DEFAULT_LIMITS = {
  /** Login and every check of a password or code. */
  credentials: { max: 20, windowMs: 60_000 },
  register: { max: 10, windowMs: 60 * 60_000 },
} satisfies Record<string, Limit>;
export type Bucket = keyof typeof DEFAULT_LIMITS;

/**
 * Fixed-window counter per client address, kept in the database
 * (`rate_limit_window`), so all API processes share it and a restart does not
 * reset it. The worker deletes windows that have ended.
 */
@Injectable()
export class RateLimiter {
  /** Replaceable in tests. */
  limits: Record<Bucket, Limit> = { ...DEFAULT_LIMITS };
  now: () => number = Date.now;

  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  /** Counts one attempt and throws `rate_limited` once the window is used up. */
  async hit(bucket: Bucket, client: string): Promise<void> {
    const limit = this.limits[bucket];
    const now = new Date(this.now());
    const resetAt = new Date(now.getTime() + limit.windowMs);
    // One statement: a new or ended window starts at 1, a running one counts up.
    const count = await withIdentity(this.pool, async (c) =>
      (
        await c.query<{ count: number }>(
          `INSERT INTO rate_limit_window (bucket, client, count, reset_at) VALUES ($1, $2, 1, $4)
           ON CONFLICT (bucket, client) DO UPDATE SET
             count    = CASE WHEN rate_limit_window.reset_at <= $3 THEN 1 ELSE rate_limit_window.count + 1 END,
             reset_at = CASE WHEN rate_limit_window.reset_at <= $3 THEN $4 ELSE rate_limit_window.reset_at END
           RETURNING count`,
          [bucket, client.slice(0, 100) || "unknown", now, resetAt],
        )
      ).rows[0]!.count,
    );
    if (count > limit.max) throw new ApiError("rate_limited");
  }
}
