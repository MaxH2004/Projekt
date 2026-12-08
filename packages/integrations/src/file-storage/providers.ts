import { link, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { assertSafeKey, type FileStorage } from "./port.js";

/**
 * Files on a local disk under one directory. For a single server; the
 * directory must be part of the backups.
 */
export class LocalFileStorage implements FileStorage {
  readonly kind = "local";
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    assertSafeKey(key);
    return join(this.root, ...key.split("/"));
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    // Write next to the target, then link it into place: a reader never sees
    // half a file, and an existing file is never replaced (link fails).
    const temporary = `${target}.partial`;
    await writeFile(temporary, bytes, { flag: "wx" });
    try {
      await link(temporary, target);
    } finally {
      await unlink(temporary);
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch (err) {
      if ((err as { code?: string }).code === "ENOENT") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

/** Kept in memory; for tests. */
export class FakeFileStorage implements FileStorage {
  readonly kind = "fake";
  readonly files = new Map<string, Uint8Array>();

  async put(key: string, bytes: Uint8Array): Promise<void> {
    assertSafeKey(key);
    this.files.set(key, bytes);
  }

  async get(key: string): Promise<Uint8Array | null> {
    return this.files.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }
}

/** Connection to an S3-compatible bucket, e.g. STACKIT Object Storage. */
export interface ObjectStorageConfig {
  /** e.g. https://object.storage.eu01.onstackit.cloud */
  readonly endpoint: string;
  /** Signing region; STACKIT uses the region name, e.g. eu01. */
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Bucket in the path instead of the host name; needed by most self-hosted stores. */
  readonly forcePathStyle: boolean;
}

/** An SDK client for the bucket's endpoint; also used by bucket-lifecycle.ts. */
export function createS3Client(config: ObjectStorageConfig): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // Checksums only where S3 requires them: not every compatible store
    // accepts the flexible checksums the SDK would add by default.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

/**
 * Files as objects in one bucket. Keys are used as object names unchanged.
 * Like the local disk, a put never replaces an existing object: it is sent
 * with `If-None-Match: *`, which the store must honour (checked by
 * `infra/scripts/check-object-storage.mjs`).
 */
export class ObjectStorage implements FileStorage {
  readonly kind = "s3";
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: ObjectStorageConfig) {
    this.bucket = config.bucket;
    this.client = createS3Client(config);
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    assertSafeKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: "application/octet-stream",
        IfNoneMatch: "*",
      }),
    );
  }

  async get(key: string): Promise<Uint8Array | null> {
    assertSafeKey(key);
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!response.Body) throw new Error(`Object storage returned no body for ${key}`);
      return await response.Body.transformToByteArray();
    } catch (err) {
      if (err instanceof NoSuchKey || (err as { name?: string }).name === "NotFound") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    // Deleting a missing object succeeds, as on the local disk.
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /** Closes the connections; for tests and scripts. */
  close(): void {
    this.client.destroy();
  }
}

export type FileStorageKind = "none" | "local" | "fake" | "s3";

export interface FileStorageSettings {
  readonly kind: string;
  /** FILE_STORAGE=local */
  readonly directory?: string | undefined;
  /** FILE_STORAGE=s3 */
  readonly s3?: Partial<ObjectStorageConfig> | undefined;
}

/** Picks the storage by configuration (FILE_STORAGE and its settings). `none` = uploads are refused. */
export function createFileStorage({ kind, directory, s3 }: FileStorageSettings): FileStorage | null {
  switch (kind) {
    case "none":
      return null;
    case "local":
      if (!directory) throw new RangeError("FILE_STORAGE=local needs FILE_STORAGE_DIR");
      return new LocalFileStorage(directory);
    case "fake":
      return new FakeFileStorage();
    case "s3":
      return new ObjectStorage(objectStorageConfig(s3 ?? {}));
    default:
      throw new RangeError(`Unknown FILE_STORAGE: ${kind}`);
  }
}

/** Checks that every S3 setting is present; the message names the missing variables. */
export function objectStorageConfig(s3: Partial<ObjectStorageConfig>): ObjectStorageConfig {
  const { endpoint, region, bucket, accessKeyId, secretAccessKey } = s3;
  const missing = Object.entries({ S3_ENDPOINT: endpoint, S3_REGION: region, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey })
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) throw new RangeError(`FILE_STORAGE=s3 needs ${missing.join(", ")}`);
  return { endpoint: endpoint!, region: region!, bucket: bucket!, accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey!, forcePathStyle: s3.forcePathStyle ?? false };
}
