import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Client } from "pg";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));

/** Key of the advisory lock that serializes concurrent runs (e.g. two instances starting at once). */
const MIGRATION_LOCK_KEY = 4_711_001;

const checksum = (sql: string): string => createHash("sha256").update(sql).digest("hex");

/**
 * Applies all SQL files that have not been applied yet, in name order, each
 * in its own transaction. Returns the newly applied files.
 *
 * An applied migration must never change (docs/STRUCTURE.md): the SHA-256 of
 * every file is stored, and a run refuses to start when an applied file was
 * edited or removed. Rows recorded before checksums existed are filled in on
 * the next run.
 */
export async function migrate(client: Client): Promise<string[]> {
  await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
  try {
    return await applyPending(client);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
  }
}

async function applyPending(client: Client): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  await client.query("ALTER TABLE schema_migration ADD COLUMN IF NOT EXISTS checksum text");

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const sqlByFile = new Map<string, string>();
  for (const file of files) sqlByFile.set(file, await readFile(MIGRATIONS_DIR + file, "utf8"));

  const done = (await client.query<{ name: string; checksum: string | null }>("SELECT name, checksum FROM schema_migration")).rows;
  for (const row of done) {
    const sql = sqlByFile.get(row.name);
    if (sql === undefined) throw new Error(`Migration ${row.name} was applied but its file is missing`);
    if (row.checksum === null) {
      await client.query("UPDATE schema_migration SET checksum = $2 WHERE name = $1", [row.name, checksum(sql)]);
    } else if (row.checksum !== checksum(sql)) {
      throw new Error(`Migration ${row.name} was changed after it was applied; add a new migration instead`);
    }
  }

  const doneNames = new Set(done.map((r) => r.name));
  const applied: string[] = [];
  for (const file of files) {
    if (doneNames.has(file)) continue;
    const sql = sqlByFile.get(file)!;
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)", [file, checksum(sql)]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw new Error(`Migration ${file} failed`, { cause: err });
    }
    applied.push(file);
  }
  return applied;
}
