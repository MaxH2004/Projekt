import {
  claimNextJob,
  completeJob,
  failJob,
  generateRentCharges,
  reclaimStaleJobs,
  refreshDueDates,
  seedChartOfAccounts,
  SKR04_RENTAL_2026,
  withTenant,
  type QueuedJob,
} from "@hv/db";
import type { Pool } from "pg";

export type QueueHandler = (pool: Pool, job: QueuedJob) => Promise<string>;

function requireTenantId(job: QueuedJob): string {
  if (!job.tenantId) throw new Error(`Job ${job.id} (${job.kind}) requires tenantId`);
  return job.tenantId;
}

/** Event-driven job handlers processed from `job_queue`. */
export const QUEUE_HANDLERS: Readonly<Record<string, QueueHandler>> = {
  "rent_charges.generate": async (pool, job) => {
    const tenantId = requireTenantId(job);
    const month = typeof job.payload.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(job.payload.month) ? job.payload.month : null;
    if (!month) throw new Error(`Job ${job.id}: invalid payload.month`);
    const created = await withTenant(pool, tenantId, (c) => generateRentCharges(c, tenantId, month));
    return `${created.length} charges for ${month}`;
  },
  "due_dates.refresh": async (pool, job) => {
    const tenantId = requireTenantId(job);
    const changed = await withTenant(pool, tenantId, (c) => refreshDueDates(c));
    return `${changed} due dates corrected`;
  },
  "chart.sync": async (pool, job) => {
    const tenantId = requireTenantId(job);
    const added = await withTenant(pool, tenantId, (c) => seedChartOfAccounts(c, tenantId, SKR04_RENTAL_2026));
    return `${added.length} accounts added`;
  },
};

export interface QueueOutcome {
  readonly id: number;
  readonly kind: string;
  readonly status: "done" | "pending" | "failed";
  readonly detail: string;
}

/**
 * Claims and executes up to `limit` due jobs from `job_queue`. Reclaims stale
 * locks first if requested. Safe to run concurrently across worker instances.
 */
export async function processQueueBatch(
  pool: Pool,
  workerId: string,
  options?: { handlers?: Readonly<Record<string, QueueHandler>>; limit?: number; now?: Date; reclaimStale?: boolean },
): Promise<QueueOutcome[]> {
  const handlers = options?.handlers ?? QUEUE_HANDLERS;
  const limit = options?.limit ?? 20;
  if (options?.reclaimStale) await reclaimStaleJobs(pool, 900, options?.now ?? new Date());

  const outcomes: QueueOutcome[] = [];
  for (let i = 0; i < limit; i++) {
    const job = await claimNextJob(pool, workerId, { now: options?.now });
    if (!job) break;
    const handler = handlers[job.kind];
    if (!handler) {
      const msg = `no handler registered for job kind "${job.kind}"`;
      const status = await failJob(pool, job.id, msg, { now: options?.now });
      outcomes.push({ id: job.id, kind: job.kind, status, detail: msg });
      continue;
    }
    try {
      const detail = await handler(pool, job);
      await completeJob(pool, job.id);
      outcomes.push({ id: job.id, kind: job.kind, status: "done", detail });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = await failJob(pool, job.id, msg, { now: options?.now });
      outcomes.push({ id: job.id, kind: job.kind, status, detail: msg });
    }
  }
  return outcomes;
}
