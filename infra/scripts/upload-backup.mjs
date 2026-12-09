// Uploads one database dump to the backup bucket (BACKUP_S3_*, see
// backup-storage.mjs) under database/<name> and checks that the bucket is
// still protected: versioning and both removal rules in place
// (setup-backup-bucket.mjs), and keys that may not delete. An existing
// object is never replaced. Run inside the API image by
// infra/scripts/backup-to-bucket.sh:
//
//   node /app/infra/scripts/upload-backup.mjs /backups/hv-20261209T030000Z.dump
//
// Exit code 1: not uploaded. Exit code 3: uploaded, but the bucket is not
// protected as it should be.
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { backupBucketProblems, keysCanDelete, ObjectStorage } from "../../packages/integrations/dist/index.js";
import { backupDays, backupStorage } from "./backup-storage.mjs";

const file = process.argv[2];
if (!file) {
  console.error("usage: upload-backup.mjs <dump file>");
  process.exit(2);
}
const config = backupStorage();

// Storage keys allow letters, digits, dashes and slashes only.
const key = `database/${basename(file).replace(/\.dump$/, "")}`;
const bytes = await readFile(file);
const storage = new ObjectStorage(config);
try {
  await storage.put(key, bytes);
} finally {
  storage.close();
}
console.log(`uploaded ${config.bucket}/${key} (${bytes.length} bytes)`);

const problems = await backupBucketProblems(config, backupDays);
if (await keysCanDelete(config)) problems.push("the backup keys may delete objects; remove ObjectStorageObjectsDelete from their policy");
if (problems.length > 0) {
  console.error(`backup bucket not protected: ${problems.join("; ")}`);
  process.exit(3);
}
