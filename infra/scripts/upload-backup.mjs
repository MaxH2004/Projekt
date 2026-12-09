// Uploads one database dump to the backup bucket (BACKUP_S3_BUCKET, with the
// endpoint and keys of S3_*) under database/<name> and makes sure the bucket
// removes dumps after BACKUP_DAYS days (default 30). An existing object is
// never replaced. Run inside the API image by infra/scripts/backup-to-bucket.sh:
//
//   node /app/infra/scripts/upload-backup.mjs /backups/hv-20261209T030000Z.dump
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { expireBackups, ObjectStorage, objectStorageConfig } from "../../packages/integrations/dist/index.js";

const file = process.argv[2];
if (!file) {
  console.error("usage: upload-backup.mjs <dump file>");
  process.exit(2);
}
const days = Number(process.env.BACKUP_DAYS ?? "30");
const config = objectStorageConfig({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  bucket: process.env.BACKUP_S3_BUCKET,
  accessKeyId: process.env.S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
});

// Storage keys allow letters, digits, dashes and slashes only.
const key = `database/${basename(file).replace(/\.dump$/, "")}`;
const bytes = await readFile(file);
const storage = new ObjectStorage(config);
try {
  await storage.put(key, bytes);
} finally {
  storage.close();
}
await expireBackups(config, "database/", days);
console.log(`uploaded ${config.bucket}/${key} (${bytes.length} bytes); dumps are removed after ${days} days`);
