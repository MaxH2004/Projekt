import type { Pool } from "pg";
import { withIdentity } from "./tenant.js";

/** Deletes expired sessions and rate-limit records older than a day. Run regularly by the worker. */
export function cleanUpIdentity(pool: Pool): Promise<{ sessions: number; attempts: number }> {
  return withIdentity(pool, async (c) => ({
    sessions: (await c.query("DELETE FROM session WHERE expires_at <= now()")).rowCount ?? 0,
    attempts: (await c.query("DELETE FROM auth_attempt WHERE at < now() - interval '1 day'")).rowCount ?? 0,
  }));
}
