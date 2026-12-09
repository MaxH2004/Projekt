import {
  GetBucketLifecycleConfigurationCommand,
  GetBucketVersioningCommand,
  PutBucketLifecycleConfigurationCommand,
  type LifecycleRule,
} from "@aws-sdk/client-s3";
import { createS3Client, type ObjectStorageConfig } from "./providers.js";

/** The ID of the one rule this application manages; other rules on the bucket are kept. */
export const OLD_VERSIONS_RULE_ID = "hv-expire-old-versions";

export interface BucketLifecycleState {
  /** "Enabled", "Suspended" or undefined (never switched on). */
  readonly versioning: string | undefined;
  readonly rules: LifecycleRule[];
}

/** The rule that removes database dumps from the backup bucket. */
export const OLD_BACKUPS_RULE_ID = "hv-expire-backups";

/**
 * With versioning on, a deleted or replaced file stays as an older
 * ("noncurrent") version. This rule removes such versions for good a fixed
 * number of days after they stopped being current, so deleting a document
 * really deletes it within that period. Running it again changes nothing.
 */
export function expireOldVersions(config: ObjectStorageConfig, days: number): Promise<BucketLifecycleState> {
  return setRule(config, days, {
    ID: OLD_VERSIONS_RULE_ID,
    Status: "Enabled",
    Filter: { Prefix: "" },
    NoncurrentVersionExpiration: { NoncurrentDays: days },
  });
}

/**
 * For the backup bucket: removes every object under `prefix` ("" for all) a
 * fixed number of days after it was written. Running it again changes nothing.
 */
export function expireBackups(config: ObjectStorageConfig, prefix: string, days: number): Promise<BucketLifecycleState> {
  return setRule(config, days, {
    ID: OLD_BACKUPS_RULE_ID,
    Status: "Enabled",
    Filter: { Prefix: prefix },
    Expiration: { Days: days },
  });
}

/** Reads versioning and rules without changing anything; needs only read access to the bucket. */
export async function readLifecycle(config: ObjectStorageConfig): Promise<BucketLifecycleState> {
  const client = createS3Client(config);
  try {
    const versioning = (await client.send(new GetBucketVersioningCommand({ Bucket: config.bucket }))).Status;
    return { versioning, rules: await readRules(client, config.bucket) };
  } finally {
    client.destroy();
  }
}

/** Replaces the rule with the same ID and keeps all other rules of the bucket. */
async function setRule(config: ObjectStorageConfig, days: number, rule: LifecycleRule): Promise<BucketLifecycleState> {
  if (!Number.isInteger(days) || days < 1) throw new RangeError("days must be a positive integer");
  const client = createS3Client(config);
  try {
    const others = (await readRules(client, config.bucket)).filter((existing) => existing.ID !== rule.ID);
    await client.send(
      new PutBucketLifecycleConfigurationCommand({ Bucket: config.bucket, LifecycleConfiguration: { Rules: [...others, rule] } }),
    );
    const versioning = (await client.send(new GetBucketVersioningCommand({ Bucket: config.bucket }))).Status;
    return { versioning, rules: await readRules(client, config.bucket) };
  } finally {
    client.destroy();
  }
}

async function readRules(client: ReturnType<typeof createS3Client>, bucket: string): Promise<LifecycleRule[]> {
  try {
    return (await client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }))).Rules ?? [];
  } catch (err) {
    // A bucket without any rule answers with this error instead of an empty list.
    if ((err as { name?: string }).name === "NoSuchLifecycleConfiguration") return [];
    throw err;
  }
}
