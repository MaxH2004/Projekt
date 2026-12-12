import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimNextJob, completeJob, enqueueJob, failJob, reclaimStaleJobs, withTenant } from "./index.js";
import { resetDatabase, testDatabaseUrl } from "./test-support.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl() });
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  const seed = await resetDatabase(pool);
  tenantA = seed.a.org;
  tenantB = seed.b.org;
});

afterAll(() => pool.end());

describe("PostgreSQL event job queue", () => {
  it("enqueues per tenant with deduplication and RLS isolation", async () => {
    const baseTime = new Date("2026-06-01T09:59:00Z");
    const j1 = await withTenant(pool, tenantA, (c) =>
      enqueueJob(c, { tenantId: tenantA, kind: "due_dates.refresh", payload: { reason: "state" }, dedupKey: "state-change", runAt: baseTime }),
    );
    expect(j1).toMatchObject({ tenantId: tenantA, kind: "due_dates.refresh", status: "pending", attempts: 0 });

    // Duplicate dedupKey while pending is ignored.
    const dup = await withTenant(pool, tenantA, (c) =>
      enqueueJob(c, { tenantId: tenantA, kind: "due_dates.refresh", payload: { reason: "state" }, dedupKey: "state-change", runAt: baseTime }),
    );
    expect(dup).toBeNull();

    // Another tenant sees none of tenant A's jobs and may use the same dedupKey.
    const visibleToB = await withTenant(pool, tenantB, (c) => c.query("SELECT id FROM job_queue"));
    expect(visibleToB.rows).toEqual([]);
    const jB = await withTenant(pool, tenantB, (c) =>
      enqueueJob(c, { tenantId: tenantB, kind: "due_dates.refresh", dedupKey: "state-change", runAt: baseTime }),
    );
    expect(jB?.tenantId).toBe(tenantB);

    // Tenant A cannot enqueue for Tenant B.
    await expect(
      withTenant(pool, tenantA, (c) => enqueueJob(c, { tenantId: tenantB, kind: "due_dates.refresh" })),
    ).rejects.toThrow(/row-level security/);
  });

  it("claims due jobs atomically with SKIP LOCKED, supports retry backoff, dead-lettering and stale reclaim", async () => {
    const t0 = new Date("2026-06-01T10:00:00Z");
    const claimed1 = await claimNextJob(pool, "worker-1", { now: t0 });
    const claimed2 = await claimNextJob(pool, "worker-2", { now: t0 });
    expect(claimed1?.id).not.toBe(claimed2?.id);
    expect(await claimNextJob(pool, "worker-3", { now: t0 })).toBeNull();

    await completeJob(pool, claimed1!.id);
    // Re-using dedupKey succeeds again once the earlier job is done.
    const reEnqueued = await withTenant(pool, claimed1!.tenantId!, (c) =>
      enqueueJob(c, { tenantId: claimed1!.tenantId!, kind: "due_dates.refresh", dedupKey: "state-change", maxAttempts: 2, runAt: t0 }),
    );
    expect(reEnqueued).not.toBeNull();

    // Fail with retry, then fail again to reach dead-letter `failed`.
    const c2 = await claimNextJob(pool, "worker-1", { now: new Date("2026-06-01T10:01:00Z") });
    expect(c2?.id).toBe(reEnqueued!.id);
    expect(await failJob(pool, c2!.id, "transient error", { retryDelaySeconds: 30, now: new Date("2026-06-01T10:01:00Z") })).toBe("pending");
    // Not due yet at 10:01:10.
    expect(await claimNextJob(pool, "worker-1", { now: new Date("2026-06-01T10:01:10Z") })).toBeNull();
    // Due at 10:01:35.
    const retry = await claimNextJob(pool, "worker-1", { now: new Date("2026-06-01T10:01:35Z") });
    expect(retry).toMatchObject({ id: reEnqueued!.id, attempts: 2 });
    expect(await failJob(pool, retry!.id, "permanent error", { now: new Date("2026-06-01T10:01:35Z") })).toBe("failed");

    // Reclaim claimed2 which has been running since 10:00:00.
    expect(await reclaimStaleJobs(pool, 600, new Date("2026-06-01T10:05:00Z"))).toBe(0);
    expect(await reclaimStaleJobs(pool, 600, new Date("2026-06-01T10:15:00Z"))).toBe(1);
    const reclaimed = await claimNextJob(pool, "worker-3", { now: new Date("2026-06-01T10:15:00Z") });
    expect(reclaimed).toMatchObject({ id: claimed2!.id, attempts: 2 });
    // Previous owner (worker-2) lost the lease and cannot fail or complete the job anymore.
    expect(await failJob(pool, claimed2!.id, "stale worker timeout", { workerId: "worker-2", now: new Date("2026-06-01T10:16:00Z") })).toBeNull();
    expect(await completeJob(pool, claimed2!.id, "worker-2")).toBe(false);
    expect(await completeJob(pool, reclaimed!.id, "worker-3")).toBe(true);
  });
});
