import { generateRentCharges, refreshDueDates, seedChartOfAccounts, SKR04_RENTAL_2026, todayInGermany, withIdentity, withTenant } from "@hv/db";
import type { Pool } from "pg";

export interface Job {
  /** Stable name; also the key of the database lock that keeps instances apart. */
  readonly name: string;
  run(pool: Pool, now: Date): Promise<string>;
}

/** Month YYYY-MM of a moment in Germany (Europe/Berlin). */
export const monthOf = (now: Date) => todayInGermany(now).slice(0, 7);

/** Runs a per-organization callback, isolating failures so one broken tenant never starves the rest. */
async function forEachOrganization(
  pool: Pool,
  fn: (id: string) => Promise<number>,
  whereClause = "",
): Promise<{ total: number; orgs: number; failed: number }> {
  // Only the identity role may list organizations; tenant data needs one transaction each.
  const organizations = (
    await withIdentity(pool, (c) => c.query<{ id: string }>(`SELECT id FROM organization ${whereClause} ORDER BY created_at`))
  ).rows;
  let total = 0;
  let failed = 0;
  for (const { id } of organizations) {
    try {
      total += await fn(id);
    } catch (err) {
      failed += 1;
      console.error(JSON.stringify({ at: new Date().toISOString(), orgId: id, error: err instanceof Error ? err.message : String(err) }));
    }
  }
  return { total, orgs: organizations.length, failed };
}

/**
 * Creates the current month's rent charges for every organization. The same
 * as pressing "create charges" for the month; running it again adds nothing.
 */
export const rentChargesJob: Job = {
  name: "rent-charges",
  async run(pool, now) {
    const month = monthOf(now);
    const bookingDate = todayInGermany(now);
    const { total, orgs, failed } = await forEachOrganization(
      pool,
      async (id) => (await withTenant(pool, id, (c) => generateRentCharges(c, id, month, bookingDate))).length,
      "WHERE auto_generate_charges = true",
    );
    return `${total} charges for ${month} in ${orgs} organizations${failed > 0 ? ` (${failed} failed)` : ""}`;
  },
};

/**
 * Recalculates due dates of rent charges (§ 556b (1) BGB) for every
 * organization, so charges created before the rule, or before a building's
 * state was known, follow it.
 */
export const dueDatesJob: Job = {
  name: "due-dates",
  async run(pool) {
    const { total, orgs, failed } = await forEachOrganization(pool, (id) => withTenant(pool, id, (c) => refreshDueDates(c)));
    return `${total} due dates corrected in ${orgs} organizations${failed > 0 ? ` (${failed} failed)` : ""}`;
  },
};

export const sessionCleanupJob: Job = {
  name: "session-cleanup",
  async run(pool) {
    const [sessions, windows, oauthStates] = await withIdentity(pool, async (c) => [
      (await c.query("DELETE FROM session WHERE expires_at <= now()")).rowCount ?? 0,
      (await c.query("DELETE FROM rate_limit_window WHERE reset_at <= now()")).rowCount ?? 0,
      (await c.query("DELETE FROM oauth_state WHERE expires_at <= now()")).rowCount ?? 0,
    ]);
    return `${sessions} expired sessions, ${windows} ended rate-limit windows, and ${oauthStates} expired OAuth states deleted`;
  },
};

/**
 * Adds accounts that were added to the chart after an organization was
 * created. Existing accounts are left as they are.
 */
export const chartSyncJob: Job = {
  name: "chart-sync",
  async run(pool) {
    const { total, orgs, failed } = await forEachOrganization(
      pool,
      async (id) => (await withTenant(pool, id, (c) => seedChartOfAccounts(c, id, SKR04_RENTAL_2026))).length,
    );
    return `${total} accounts added in ${orgs} organizations${failed > 0 ? ` (${failed} failed)` : ""}`;
  },
};

export const JOBS: readonly Job[] = [chartSyncJob, rentChargesJob, dueDatesJob, sessionCleanupJob];

/** Lock key per job name, the same in every worker instance. */
function lockKey(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return hash;
}

/**
 * Runs a job unless another worker instance is running it right now. The
 * lock belongs to one connection and ends with it, also if the process dies.
 */
export async function runExclusive(pool: Pool, job: Job, now: Date): Promise<string | null> {
  const lock = await pool.connect();
  let broken = false;
  try {
    const { rows } = await lock.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [lockKey(job.name)]);
    if (!rows[0]!.locked) return null;
    try {
      return await job.run(pool, now);
    } finally {
      try {
        await lock.query("SELECT pg_advisory_unlock($1)", [lockKey(job.name)]);
      } catch {
        broken = true;
      }
    }
  } catch (err) {
    broken = true;
    throw err;
  } finally {
    lock.release(broken);
  }
}
