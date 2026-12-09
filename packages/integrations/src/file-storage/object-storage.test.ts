import { randomUUID } from "node:crypto";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketVersioningCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  backupBucketProblems,
  copyMissingObjects,
  expireBackups,
  expireOldVersions,
  keysCanDelete,
  listKeys,
  ObjectStorage,
  OLD_BACKUPS_RULE_ID,
  OLD_VERSIONS_RULE_ID,
  setUpBackupBucket,
  type ObjectStorageConfig,
} from "../index.js";

// Runs against a real S3-compatible server (infra/compose.yaml starts one).
// Each run uses its own bucket and removes it afterwards.
const endpoint = process.env.TEST_S3_ENDPOINT;
if (!endpoint) throw new Error("TEST_S3_ENDPOINT is not set (e.g. http://127.0.0.1:8333)");

const config: ObjectStorageConfig = {
  endpoint,
  region: "eu01",
  bucket: `hv-test-${randomUUID()}`,
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? "test",
  secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? "test",
  forcePathStyle: true,
};
const admin = new S3Client({
  endpoint: config.endpoint,
  region: config.region,
  forcePathStyle: true,
  credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
});
const storage = new ObjectStorage(config);

beforeAll(async () => {
  await admin.send(new CreateBucketCommand({ Bucket: config.bucket }));
});

afterAll(async () => {
  const listed = await admin.send(new ListObjectsV2Command({ Bucket: config.bucket }));
  for (const object of listed.Contents ?? []) await admin.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: object.Key }));
  await admin.send(new DeleteBucketCommand({ Bucket: config.bucket }));
  storage.close();
  admin.destroy();
});

describe("object storage", () => {
  it("stores, reads and deletes by key", async () => {
    const bytes = new Uint8Array(256 * 1024).map((_, i) => i % 251);
    await storage.put("org-1/doc-1", bytes);
    expect(await storage.get("org-1/doc-1")).toEqual(bytes);
    await storage.delete("org-1/doc-1");
    expect(await storage.get("org-1/doc-1")).toBeNull();
  });

  it("returns null for a missing key and deletes a missing key without error", async () => {
    expect(await storage.get("org-1/missing")).toBeNull();
    await storage.delete("org-1/missing");
  });

  it("never overwrites an existing object", async () => {
    await storage.put("org-1/doc-2", new Uint8Array([1]));
    await expect(storage.put("org-1/doc-2", new Uint8Array([2]))).rejects.toThrow();
    expect(await storage.get("org-1/doc-2")).toEqual(new Uint8Array([1]));
  });

  it("refuses unsafe keys before sending anything", async () => {
    for (const key of ["../x", "a//b", "a/b.pdf", ""]) {
      await expect(storage.put(key, new Uint8Array([1])), key).rejects.toThrow(/Unsafe storage key/);
      await expect(storage.get(key), key).rejects.toThrow(/Unsafe storage key/);
    }
  });
});

describe("bucket lifecycle", () => {
  // A bucket of its own without objects, so it can be removed although versioned.
  const lifecycle = { ...config, bucket: `hv-test-lc-${randomUUID()}` };

  beforeAll(async () => {
    await admin.send(new CreateBucketCommand({ Bucket: lifecycle.bucket }));
    await admin.send(new PutBucketVersioningCommand({ Bucket: lifecycle.bucket, VersioningConfiguration: { Status: "Enabled" } }));
  });
  afterAll(() => admin.send(new DeleteBucketCommand({ Bucket: lifecycle.bucket })));

  it("expires old versions after the given days, keeps other rules and can run again", async () => {
    const other = { ID: "set-elsewhere", Status: "Enabled" as const, Filter: { Prefix: "tmp/" }, Expiration: { Days: 7 } };
    await admin.send(new PutBucketLifecycleConfigurationCommand({ Bucket: lifecycle.bucket, LifecycleConfiguration: { Rules: [other] } }));

    await expireOldVersions(lifecycle, 60);
    const state = await expireOldVersions(lifecycle, 30);

    expect(state.versioning).toBe("Enabled");
    expect(state.rules.map((rule) => rule.ID).sort()).toEqual([OLD_VERSIONS_RULE_ID, "set-elsewhere"]);
    const ours = state.rules.find((rule) => rule.ID === OLD_VERSIONS_RULE_ID);
    expect(ours?.Status).toBe("Enabled");
    expect(ours?.NoncurrentVersionExpiration?.NoncurrentDays).toBe(30);
  });

  it("refuses a period that is not a positive number of days", async () => {
    await expect(expireOldVersions(lifecycle, 0)).rejects.toThrow(RangeError);
    await expect(expireOldVersions(lifecycle, 1.5)).rejects.toThrow(RangeError);
  });

  it("expires backups under a prefix next to the rule for old versions", async () => {
    await expireOldVersions(lifecycle, 30);
    await expireBackups(lifecycle, "database/", 45);
    const state = await expireBackups(lifecycle, "database/", 30);

    const backups = state.rules.find((rule) => rule.ID === OLD_BACKUPS_RULE_ID);
    expect(backups?.Expiration?.Days).toBe(30);
    expect(backups?.Filter?.Prefix).toBe("database/");
    expect(state.rules.some((rule) => rule.ID === OLD_VERSIONS_RULE_ID)).toBe(true);
    await expect(expireBackups(lifecycle, "database/", 0)).rejects.toThrow(RangeError);
  });
});

describe("backup bucket", () => {
  // The local S3 server refuses every write once a bucket has an expiration
  // rule, so the rules are tested on a bucket of their own.
  const source = { ...config, bucket: `hv-test-src-${randomUUID()}` };
  const target = { ...config, bucket: `hv-test-dst-${randomUUID()}` };
  const backup = { ...config, bucket: `hv-test-bak-${randomUUID()}` };

  beforeAll(async () => {
    for (const bucket of [source.bucket, target.bucket, backup.bucket]) await admin.send(new CreateBucketCommand({ Bucket: bucket }));
  });
  afterAll(async () => {
    for (const bucket of [source.bucket, target.bucket, backup.bucket]) {
      const versions = await admin.send(new ListObjectVersionsCommand({ Bucket: bucket }));
      for (const v of [...(versions.Versions ?? []), ...(versions.DeleteMarkers ?? [])]) {
        await admin.send(new DeleteObjectCommand({ Bucket: bucket, Key: v.Key, VersionId: v.VersionId }));
      }
      await admin.send(new DeleteBucketCommand({ Bucket: bucket }));
    }
  });

  it("reports a bucket without versioning and rules, and is fine once set up", async () => {
    expect(await backupBucketProblems(backup, 30)).toHaveLength(3);
    await admin.send(new PutBucketVersioningCommand({ Bucket: backup.bucket, VersioningConfiguration: { Status: "Enabled" } }));
    const state = await setUpBackupBucket(backup, 30);
    expect(state.rules.find((rule) => rule.ID === OLD_BACKUPS_RULE_ID)?.Expiration?.Days).toBe(30);
    expect(await backupBucketProblems(backup, 30)).toEqual([]);
    expect(await backupBucketProblems(backup, 31)).toHaveLength(2);
  });

  it("copies only the objects that are not there yet and lists keys in order", async () => {
    const from = new ObjectStorage(source);
    await from.put("org-1/doc-b", new Uint8Array([2]));
    await from.put("org-1/doc-a", new Uint8Array([1]));
    expect(await copyMissingObjects(source, target, "files/")).toEqual({ copied: 2, present: 0 });
    await from.put("org-2/doc-c", new Uint8Array([3]));
    expect(await copyMissingObjects(source, target, "files/")).toEqual({ copied: 1, present: 2 });
    from.close();

    expect(await listKeys(target, "files/")).toEqual(["files/org-1/doc-a", "files/org-1/doc-b", "files/org-2/doc-c"]);
    const to = new ObjectStorage(target);
    expect(await to.get("files/org-2/doc-c")).toEqual(new Uint8Array([3]));
    to.close();
  });

  it("finds out that unrestricted keys may delete", async () => {
    expect(await keysCanDelete(target)).toBe(true);
  });
});
