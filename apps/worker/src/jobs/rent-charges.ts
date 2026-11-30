import { generateCharges, withIdentity, withTenant } from "@hv/db";
import type pg from "pg";

/** The calendar month (YYYY-MM) of `now` in Germany, where the landlords are. */
export function currentMonth(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit" }).formatToParts(now);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

/**
 * Creates and corrects the rent charges of the current month for every
 * organization. Safe to run any number of times: existing charges are only
 * corrected where the rent data changed. Each organization runs in its own
 * transaction, so one failure does not stop the others.
 */
export async function runChargeGeneration(pool: pg.Pool, now: Date): Promise<{ month: string; organizations: number; created: number; failed: string[] }> {
  const month = currentMonth(now);
  const ids = await withIdentity(pool, async (c) => (await c.query<{ id: string }>("SELECT id FROM organization ORDER BY id")).rows.map((r) => r.id));
  let created = 0;
  const failed: string[] = [];
  for (const id of ids) {
    try {
      created += (await withTenant(pool, id, (c) => generateCharges(c, id, month))).created;
    } catch {
      failed.push(id);
    }
  }
  return { month, organizations: ids.length, created, failed };
}
