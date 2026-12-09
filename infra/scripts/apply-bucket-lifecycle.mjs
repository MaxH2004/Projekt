// Sets the rule that removes old versions of files in the environment's
// bucket (S3_* variables) for good, 30 days after they were deleted or
// replaced. Other rules on the bucket are kept; running it again changes
// nothing. Run on the server inside the API image, which has the settings:
//
//   docker compose -f infra/docker/compose.deploy.yaml --env-file infra/docker/.env \
//     run --rm --no-deps api node /app/infra/scripts/apply-bucket-lifecycle.mjs
//
// The deleting itself is done by the provider, once a day or so; this only
// sets the rule and prints what the bucket reports back.
import { expireOldVersions, objectStorageConfig, OLD_VERSIONS_RULE_ID } from "../../packages/integrations/dist/index.js";

const DAYS = 30;

const config = objectStorageConfig({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  bucket: process.env.S3_BUCKET,
  accessKeyId: process.env.S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
});

const state = await expireOldVersions(config, DAYS);
const ours = state.rules.find((rule) => rule.ID === OLD_VERSIONS_RULE_ID);

console.log(`bucket      ${config.bucket}`);
console.log(`versioning  ${state.versioning ?? "never enabled"}`);
for (const rule of state.rules) console.log(`rule        ${JSON.stringify(rule)}`);

if (ours?.Status !== "Enabled" || ours.NoncurrentVersionExpiration?.NoncurrentDays !== DAYS) {
  console.log(`FAILED: the bucket does not report the rule ${OLD_VERSIONS_RULE_ID} with ${DAYS} days.`);
  process.exit(1);
}
if (state.versioning !== "Enabled") {
  console.log("Note: versioning is not enabled, so there are no old versions to remove; the rule is harmless.");
}
console.log(`ok: old versions are removed ${DAYS} days after a file was deleted or replaced.`);
