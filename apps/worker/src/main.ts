// Entry point for background jobs, run every hour: rent charges of the
// current month, and deleting expired sessions and old rate-limit records. A job queue (pg-boss) comes with jobs
// that need retries or run on demand.
import pg from "pg";
import { cleanUpIdentity } from "@hv/db";
import { runChargeGeneration } from "./jobs/rent-charges.js";

const HOUR_MS = 60 * 60 * 1000;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url });

async function tick(): Promise<void> {
  try {
    const result = await runChargeGeneration(pool, new Date());
    // Log lines are for operators, not users.
    console.log(JSON.stringify({ job: "rent-charges", ...result }));
  } catch (err) {
    console.error(JSON.stringify({ job: "rent-charges", error: String(err) }));
  }
  try {
    console.log(JSON.stringify({ job: "identity-cleanup", ...(await cleanUpIdentity(pool)) }));
  } catch (err) {
    console.error(JSON.stringify({ job: "identity-cleanup", error: String(err) }));
  }
}

await tick();
const timer = setInterval(() => void tick(), HOUR_MS);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    void pool.end().then(() => process.exit(0));
  });
}
