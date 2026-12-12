import type pg from "pg";
import { withIdentity } from "./tenant.js";

export type QueuedJobStatus = "pending" | "running" | "done" | "failed";

export interface QueuedJob {
  readonly id: number;
  readonly tenantId: string | null;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
  readonly dedupKey: string | null;
  readonly status: QueuedJobStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly runAt: string;
  readonly lockedAt: string | null;
  readonly lockedBy: string | null;
  readonly completedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface EnqueueJobInput {
  readonly tenantId?: string | null;
  readonly kind: string;
  readonly payload?: Record<string, unknown>;
  readonly dedupKey?: string | null;
  readonly runAt?: Date;
  readonly maxAttempts?: number;
}

const COLUMNS = `id::int, tenant_id AS "tenantId", kind, payload, dedup_key AS "dedupKey", status,
  attempts, max_attempts AS "maxAttempts", run_at::text AS "runAt", locked_at::text AS "lockedAt",
  locked_by AS "lockedBy", completed_at::text AS "completedAt", last_error AS "lastError", created_at::text AS "createdAt"`;

/**
 * Enqueues a background job inside an existing transaction (either `withTenant`
 * as `hv_app` or `withIdentity` as `hv_auth`). When `dedupKey` is set and an
 * active (`pending` or `running`) job with the same `(tenantId, kind, dedupKey)`
 * already exists, returns `null` without inserting a duplicate.
 */
export async function enqueueJob(client: pg.PoolClient, input: EnqueueJobInput): Promise<QueuedJob | null> {
  const res = await client.query<QueuedJob>(
    `INSERT INTO job_queue (tenant_id, kind, payload, dedup_key, run_at, max_attempts)
     VALUES ($1, $2, $3::jsonb, $4, coalesce($5::timestamptz, now()), coalesce($6::int, 5))
     ON CONFLICT (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, dedup_key)
       WHERE dedup_key IS NOT NULL AND status IN ('pending', 'running')
     DO NOTHING
     RETURNING ${COLUMNS}`,
    [
      input.tenantId ?? null,
      input.kind,
      JSON.stringify(input.payload ?? {}),
      input.dedupKey ?? null,
      input.runAt ? input.runAt.toISOString() : null,
      input.maxAttempts ?? null,
    ],
  );
  return res.rows[0] ?? null;
}

/**
 * Atomically claims the next due pending job using FOR UPDATE SKIP LOCKED, so
 * multiple worker processes never run the same job concurrently.
 */
export function claimNextJob(pool: pg.Pool, workerId: string, options?: { kinds?: readonly string[]; now?: Date }): Promise<QueuedJob | null> {
  const nowIso = (options?.now ?? new Date()).toISOString();
  const kinds = options?.kinds && options.kinds.length > 0 ? [...options.kinds] : null;
  return withIdentity(pool, async (c) => {
    const res = await c.query<QueuedJob>(
      `WITH next_job AS (
         SELECT id FROM job_queue
         WHERE status = 'pending' AND run_at <= $1::timestamptz
           AND ($3::text[] IS NULL OR kind = ANY($3::text[]))
         ORDER BY run_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE job_queue q
       SET status = 'running', attempts = q.attempts + 1, locked_at = $1::timestamptz, locked_by = $2
       FROM next_job
       WHERE q.id = next_job.id
       RETURNING q.id::int, q.tenant_id AS "tenantId", q.kind, q.payload, q.dedup_key AS "dedupKey", q.status,
         q.attempts, q.max_attempts AS "maxAttempts", q.run_at::text AS "runAt", q.locked_at::text AS "lockedAt",
         q.locked_by AS "lockedBy", q.completed_at::text AS "completedAt", q.last_error AS "lastError", q.created_at::text AS "createdAt"`,
      [nowIso, workerId, kinds],
    );
    return res.rows[0] ?? null;
  });
}

/** Marks a claimed job as completed, guarding against stale-reclaim races via optional `workerId`. */
export function completeJob(pool: pg.Pool, id: number, workerId?: string): Promise<boolean> {
  return withIdentity(pool, async (c) => {
    const res = await c.query(
      `UPDATE job_queue
       SET status = 'done', completed_at = now(), locked_at = NULL, locked_by = NULL, last_error = NULL
       WHERE id = $1 AND status = 'running' AND ($2::text IS NULL OR locked_by = $2)`,
      [id, workerId ?? null],
    );
    return (res.rowCount ?? 0) === 1;
  });
}

/**
 * Records a job failure. Re-queues with exponential backoff while attempts remain,
 * or moves the job to `failed` (dead-lettered) once `max_attempts` is reached.
 * When `workerId` is supplied, only updates if this worker still holds the lease.
 */
export function failJob(
  pool: pg.Pool,
  id: number,
  error: string,
  options?: { workerId?: string; retryDelaySeconds?: number; now?: Date },
): Promise<"pending" | "failed" | null> {
  const nowIso = (options?.now ?? new Date()).toISOString();
  const truncated = error.slice(0, 2000);
  return withIdentity(pool, async (c) => {
    const res = await c.query<{ status: "pending" | "failed" }>(
      `UPDATE job_queue
       SET status = CASE WHEN attempts < max_attempts THEN 'pending' ELSE 'failed' END,
           run_at = CASE
             WHEN attempts < max_attempts THEN $3::timestamptz + make_interval(secs => coalesce($4::double precision, least(3600, 15 * power(2, greatest(attempts - 1, 0)))))
             ELSE run_at
           END,
           locked_at = NULL,
           locked_by = NULL,
           completed_at = CASE WHEN attempts >= max_attempts THEN $3::timestamptz ELSE NULL END,
           last_error = $2
       WHERE id = $1 AND status = 'running' AND ($5::text IS NULL OR locked_by = $5)
       RETURNING status`,
      [id, truncated, nowIso, options?.retryDelaySeconds ?? null, options?.workerId ?? null],
    );
    return res.rows[0]?.status ?? null;
  });
}

/**
 * Reclaims jobs stuck in `running` longer than `staleAfterSeconds` (e.g. after a
 * worker crash). Jobs with remaining attempts go back to `pending`; exhausted ones
 * become `failed`. Returns the number of reclaimed jobs.
 */
export function reclaimStaleJobs(pool: pg.Pool, staleAfterSeconds = 900, now = new Date()): Promise<number> {
  return withIdentity(pool, async (c) => {
    const res = await c.query(
      `UPDATE job_queue
       SET status = CASE WHEN attempts < max_attempts THEN 'pending' ELSE 'failed' END,
           run_at = CASE WHEN attempts < max_attempts THEN $1::timestamptz ELSE run_at END,
           locked_at = NULL,
           locked_by = NULL,
           completed_at = CASE WHEN attempts >= max_attempts THEN $1::timestamptz ELSE NULL END,
           last_error = coalesce(last_error, 'worker lock timed out')
       WHERE status = 'running' AND locked_at < $1::timestamptz - make_interval(secs => $2::double precision)`,
      [now.toISOString(), staleAfterSeconds],
    );
    return res.rowCount ?? 0;
  });
}
