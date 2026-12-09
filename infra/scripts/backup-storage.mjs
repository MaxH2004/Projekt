// Settings shared by the backup scripts. The application's bucket comes from
// S3_*; the backup bucket from BACKUP_S3_*, which belong to a project of
// their own whose keys may not delete (docs/OPERATIONS.md, "Backups").
// Endpoint, region and keys fall back to S3_* where BACKUP_S3_* is empty,
// for a local setup with one store.
import { objectStorageConfig } from "../../packages/integrations/dist/index.js";

const env = process.env;
const forcePathStyle = (name) => (env[name] ?? env.S3_FORCE_PATH_STYLE) === "true";

/** Days after which the backup bucket removes what it holds (BACKUP_DAYS, default 30). */
export const backupDays = Number(env.BACKUP_DAYS || "30");

export function appStorage() {
  return objectStorageConfig({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
  });
}

export function backupStorage() {
  return objectStorageConfig({
    endpoint: env.BACKUP_S3_ENDPOINT || env.S3_ENDPOINT,
    region: env.BACKUP_S3_REGION || env.S3_REGION,
    bucket: env.BACKUP_S3_BUCKET,
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID || env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY || env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: forcePathStyle("BACKUP_S3_FORCE_PATH_STYLE"),
  });
}
