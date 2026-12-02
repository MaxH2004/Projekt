import { randomUUID } from "node:crypto";
import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ObjectStorage, type ObjectStorageConfig } from "../index.js";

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
