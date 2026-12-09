// Writes the newest database dump of the backup bucket (BACKUP_S3_*) to
// standard output and its name to standard error. Refuses a dump older than
// MAX_AGE_HOURS (default 48): then the nightly backup has stopped. Run inside
// the API image by infra/scripts/restore-check-from-bucket.sh.
import { listKeys, ObjectStorage } from "../../packages/integrations/dist/index.js";
import { backupStorage } from "./backup-storage.mjs";

const config = backupStorage();
const keys = await listKeys(config, "database/hv-");
const newest = keys.at(-1);
if (!newest) {
  console.error("no dump in the backup bucket");
  process.exit(4);
}
const match = /hv-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(newest);
const hours = match ? (Date.now() - Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6])) / 3_600_000 : Infinity;
const maxHours = Number(process.env.MAX_AGE_HOURS || "48");
if (hours > maxHours) {
  console.error(`newest dump ${newest} is older than ${maxHours} hours`);
  process.exit(4);
}
const storage = new ObjectStorage(config);
try {
  const bytes = await storage.get(newest);
  if (!bytes) throw new Error(`${newest} disappeared`);
  process.stdout.write(bytes);
  console.error(`${newest} (${bytes.length} bytes, ${hours.toFixed(1)} hours old)`);
} finally {
  storage.close();
}
