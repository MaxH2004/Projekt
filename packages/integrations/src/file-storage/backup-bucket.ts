import { DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { expireBackups, expireOldVersions, OLD_BACKUPS_RULE_ID, OLD_VERSIONS_RULE_ID, readLifecycle, type BucketLifecycleState } from "./bucket-lifecycle.js";
import { createS3Client, ObjectStorage, type ObjectStorageConfig } from "./providers.js";

/**
 * The backup bucket lives in a project of its own, and the server's keys for
 * it may write and read but neither delete nor change the bucket. With
 * versioning on, even an overwrite keeps the old version. What ends up there
 * is removed by the bucket itself: every object `days` after it was written,
 * and each replaced version `days` later. A file that still exists in the
 * application is copied again the next night, so only deleted files vanish.
 */

/** Once, with keys that may change the bucket: sets both rules and reports what the bucket says back. */
export async function setUpBackupBucket(config: ObjectStorageConfig, days: number): Promise<BucketLifecycleState> {
  await expireBackups(config, "", days);
  return expireOldVersions(config, days);
}

/** Every night, with the restricted keys: what is wrong with the bucket's settings (empty when nothing). */
export async function backupBucketProblems(config: ObjectStorageConfig, days: number): Promise<string[]> {
  const state = await readLifecycle(config);
  const problems: string[] = [];
  if (state.versioning !== "Enabled") problems.push("versioning is not enabled");
  const backups = state.rules.find((rule) => rule.ID === OLD_BACKUPS_RULE_ID);
  if (backups?.Status !== "Enabled" || backups.Expiration?.Days !== days || (backups.Filter?.Prefix ?? "") !== "") {
    problems.push(`rule ${OLD_BACKUPS_RULE_ID} (every object after ${days} days) is missing or different`);
  }
  const versions = state.rules.find((rule) => rule.ID === OLD_VERSIONS_RULE_ID);
  if (versions?.Status !== "Enabled" || versions.NoncurrentVersionExpiration?.NoncurrentDays !== days) {
    problems.push(`rule ${OLD_VERSIONS_RULE_ID} (old versions after ${days} days) is missing or different`);
  }
  return problems;
}

/**
 * Whether these keys may delete objects. Tries to delete a key that is never
 * written; where the keys may, this leaves only a delete marker behind.
 */
export async function keysCanDelete(config: ObjectStorageConfig): Promise<boolean> {
  const client = createS3Client(config);
  try {
    await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: "probe/delete-check" }));
    return true;
  } catch (err) {
    if ((err as { name?: string }).name === "AccessDenied") return false;
    throw err;
  } finally {
    client.destroy();
  }
}

/** All keys under a prefix, sorted. */
export async function listKeys(config: ObjectStorageConfig, prefix: string): Promise<string[]> {
  const client = createS3Client(config);
  const keys: string[] = [];
  try {
    let token: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const object of page.Contents ?? []) if (object.Key) keys.push(object.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  } finally {
    client.destroy();
  }
  return keys.sort();
}

export interface CopyResult {
  readonly copied: number;
  readonly present: number;
}

/**
 * Copies every object of `source` that is not yet in `target` under
 * `targetPrefix` + its key. Objects are never changed after upload, so a key
 * that is there already is skipped.
 */
export async function copyMissingObjects(source: ObjectStorageConfig, target: ObjectStorageConfig, targetPrefix: string): Promise<CopyResult> {
  const present = new Set(await listKeys(target, targetPrefix));
  const from = new ObjectStorage(source);
  const to = new ObjectStorage(target);
  let copied = 0;
  try {
    for (const key of await listKeys(source, "")) {
      if (present.has(targetPrefix + key)) continue;
      const bytes = await from.get(key);
      if (bytes === null) continue; // deleted in the meantime
      await to.put(targetPrefix + key, bytes);
      copied += 1;
    }
  } finally {
    from.close();
    to.close();
  }
  return { copied, present: present.size };
}
