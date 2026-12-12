// Background jobs and event-driven job queue (ADR 0003, ADR 0006).
// Periodic jobs run at start and then every WORKER_INTERVAL_MINUTES (default 60)
// behind an advisory lock; queued jobs are polled every WORKER_QUEUE_POLL_MS
// (default 5000) and claimed atomically via FOR UPDATE SKIP LOCKED.
import { hostname } from "node:os";
import pg from "pg";
import { JOBS, runExclusive } from "./jobs.js";
import { processQueueBatch, QUEUE_HANDLERS } from "./queue.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const intervalMinutes = Number(process.env.WORKER_INTERVAL_MINUTES ?? 60);
if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1) {
  console.error("WORKER_INTERVAL_MINUTES must be at least 1");
  process.exit(1);
}
const queuePollMs = Number(process.env.WORKER_QUEUE_POLL_MS ?? 5000);
if (!Number.isFinite(queuePollMs) || queuePollMs < 250) {
  console.error("WORKER_QUEUE_POLL_MS must be at least 250");
  process.exit(1);
}

const workerId = `${hostname()}:${process.pid}`;
const pool = new pg.Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
pool.on("error", (err) => log({ poolError: err.message }));

let runningPeriodic: Promise<void> = Promise.resolve();
let runningQueue: Promise<void> = Promise.resolve();
let periodicTimer: NodeJS.Timeout | null = null;
let queueTimer: NodeJS.Timeout | null = null;
let stopping = false;
let lastReclaimAt = 0;
const RECLAIM_INTERVAL_MS = 5 * 60_000;
const registeredKinds = Object.keys(QUEUE_HANDLERS);

async function tickPeriodic(): Promise<void> {
  for (const job of JOBS) {
    if (stopping) return;
    const started = Date.now();
    try {
      const result = await runExclusive(pool, job, new Date());
      log({ job: job.name, result: result ?? "skipped: running elsewhere", ms: Date.now() - started });
    } catch (err) {
      log({ job: job.name, error: err instanceof Error ? err.message : String(err), ms: Date.now() - started });
    }
  }
}

async function tickQueue(): Promise<void> {
  if (stopping) return;
  const nowMs = Date.now();
  const reclaimStale = nowMs - lastReclaimAt >= RECLAIM_INTERVAL_MS;
  try {
    const outcomes = await processQueueBatch(pool, workerId, {
      kinds: registeredKinds,
      reclaimStale,
      shouldStop: () => stopping,
    });
    if (reclaimStale) lastReclaimAt = nowMs;
    for (const o of outcomes) log({ queueJobId: o.id, kind: o.kind, status: o.status, detail: o.detail });
  } catch (err) {
    log({ queue: "poll_error", error: err instanceof Error ? err.message : String(err) });
  }
}

function log(entry: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
}

function schedulePeriodic(): void {
  if (stopping) return;
  periodicTimer = setTimeout(() => {
    runningPeriodic = tickPeriodic().finally(schedulePeriodic);
  }, intervalMinutes * 60_000);
}

function scheduleQueue(): void {
  if (stopping) return;
  queueTimer = setTimeout(() => {
    runningQueue = tickQueue().finally(scheduleQueue);
  }, queuePollMs);
}

runningPeriodic = tickPeriodic().finally(schedulePeriodic);
runningQueue = tickQueue().finally(scheduleQueue);
log({ started: true, workerId, intervalMinutes, queuePollMs, jobs: JOBS.map((j) => j.name), queueHandlers: registeredKinds });

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (periodicTimer) clearTimeout(periodicTimer);
  if (queueTimer) clearTimeout(queueTimer);
  log({ stopping: signal });
  await Promise.all([runningPeriodic, runningQueue]);
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
