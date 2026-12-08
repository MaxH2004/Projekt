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

/**
 * With versioning on, a deleted or replaced file stays as an older
 * ("noncurrent") version. This rule removes such versions for good a fixed
 * number of days after they stopped being current, so deleting a document
 * really deletes it within that period. Running it again changes nothing.
 */
export async function expireOldVersions(config: ObjectStorageConfig, days: number): Promise<BucketLifecycleState> {
  if (!Number.isInteger(days) || days < 1) throw new RangeError("days must be a positive integer");
  const client = createS3Client(config);
  try {
    const others = (await readRules(client, config.bucket)).filter((rule) => rule.ID !== OLD_VERSIONS_RULE_ID);
    const rule: LifecycleRule = {
      ID: OLD_VERSIONS_RULE_ID,
      Status: "Enabled",
      Filter: { Prefix: "" },
      NoncurrentVersionExpiration: { NoncurrentDays: days },
    };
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
