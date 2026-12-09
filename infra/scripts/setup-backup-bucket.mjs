// Once, when the backup bucket is new: sets the rules that remove every
// object BACKUP_DAYS (default 30) days after it was written and replaced
// versions the same number of days later. Needs keys that may change the
// bucket; take those rights away afterwards (docs/OPERATIONS.md, "Backups").
// Running it again changes nothing. On the server, in the API image:
//
//   sudo bash /opt/hv/infra/scripts/backup-to-bucket.sh --set-up-bucket
import { backupBucketProblems, keysCanDelete, setUpBackupBucket } from "../../packages/integrations/dist/index.js";
import { backupDays, backupStorage } from "./backup-storage.mjs";

const config = backupStorage();
const state = await setUpBackupBucket(config, backupDays);
console.log(`bucket      ${config.bucket}`);
console.log(`versioning  ${state.versioning ?? "never enabled"}`);
for (const rule of state.rules) console.log(`rule        ${JSON.stringify(rule)}`);

const problems = await backupBucketProblems(config, backupDays);
if (problems.length > 0) {
  console.log(`FAILED: ${problems.join("; ")}`);
  process.exit(1);
}
console.log(`ok: objects are removed ${backupDays} days after they were written, replaced versions ${backupDays} days later.`);
if (await keysCanDelete(config)) {
  console.log("Next: restrict the keys' policy to ObjectStorageObjectsRead, ObjectStorageObjectsWrite and ObjectStorageBucketsRead.");
}
