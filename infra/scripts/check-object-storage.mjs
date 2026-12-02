// Checks the bucket an environment is configured with (S3_* variables):
// writes a test object, reads it back, makes sure a second write under the
// same key is refused (the application relies on that), deletes it again.
// Run on the server inside the API image, which has the settings:
//
//   docker compose -f infra/docker/compose.deploy.yaml --env-file infra/docker/.env \
//     run --rm --no-deps api node /app/infra/scripts/check-object-storage.mjs
//
// Stops at the first failure. Leaves nothing behind unless a step fails; the
// test key starts with
// "storage-check".
import { randomUUID } from "node:crypto";
import { createFileStorage } from "../../packages/integrations/dist/index.js";

const storage = createFileStorage({
  kind: "s3",
  s3: {
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    bucket: process.env.S3_BUCKET,
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
  },
});

const key = `storage-check/${randomUUID()}`;
const bytes = new TextEncoder().encode("hv object storage check");
let failed = false;

// Each step builds on the one before; after a failure the rest are skipped.
async function step(name, run) {
  if (failed) {
    console.log(`skipped ${name}`);
    return;
  }
  try {
    await run();
    console.log(`ok      ${name}`);
  } catch (err) {
    failed = true;
    console.log(`FAILED  ${name}: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`);
  }
}

await step("write an object", () => storage.put(key, bytes));
await step("read it back unchanged", async () => {
  const read = await storage.get(key);
  if (!read || Buffer.compare(Buffer.from(read), Buffer.from(bytes)) !== 0) throw new Error("content differs");
});
await step("refuse a second write under the same key", async () => {
  let refused = false;
  try {
    await storage.put(key, new TextEncoder().encode("overwritten"));
  } catch {
    refused = true;
  }
  if (!refused) throw new Error("the store replaced the object: it ignores If-None-Match, files could be overwritten");
});
await step("delete it", () => storage.delete(key));
await step("find nothing afterwards", async () => {
  if ((await storage.get(key)) !== null) throw new Error("object still there");
});

storage.close();
console.log(failed ? "The bucket is NOT usable as configured." : "The bucket is usable.");
process.exit(failed ? 1 : 0);
