// Copies every uploaded file of the application's bucket (S3_*) that is not
// yet in the backup bucket (BACKUP_S3_*) to files/<key> there. Files are
// never changed after upload, so a key that is there is skipped. The backup
// bucket removes each copy after BACKUP_DAYS days; a file that still exists
// is copied again the next night, a deleted one is gone for good after twice
// that time. Run inside the API image by infra/scripts/backup-to-bucket.sh.
import { copyMissingObjects } from "../../packages/integrations/dist/index.js";
import { appStorage, backupStorage } from "./backup-storage.mjs";

const result = await copyMissingObjects(appStorage(), backupStorage(), "files/");
console.log(`files: ${result.copied} copied, ${result.present} already there`);
