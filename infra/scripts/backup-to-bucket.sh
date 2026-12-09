#!/usr/bin/env bash
# Staging and production: writes a dump of the database as hv_backup
# (backup.sh, in the postgres:17 image) and uploads it to the backup bucket
# (upload-backup.mjs, in the API image). Keeps the last seven days on the
# server as well. An independent copy next to the provider's backups; it is
# restored into a self-run PostgreSQL (docs/OPERATIONS.md, "Backups").
#
# Needs in .env: BACKUP_DATABASE_URL (hv_backup, verify-full with
# sslrootcert=/etc/hv/db-ca.pem) and BACKUP_S3_BUCKET. With NOTIFY_URL set,
# a failure is posted there. Run daily by the timer from install-backup.sh;
# by hand:
#
#   sudo bash /opt/hv/infra/scripts/backup-to-bucket.sh
set -euo pipefail

repo=${HV_REPO:-/opt/hv}
env_file="$repo/infra/docker/.env"
dir=${HV_BACKUP_DIR:-/var/lib/hv/backups}
mkdir -p "$dir"
chmod 700 "$dir"

env_value() { sed -n "s/^$1=//p" "$env_file" | tail -n 1 | sed -e "s/^'\(.*\)'$/\1/" -e 's/^"\(.*\)"$/\1/'; }
url=$(env_value BACKUP_DATABASE_URL)
bucket=$(env_value BACKUP_S3_BUCKET)
notify_url=$(env_value NOTIFY_URL)

fail() {
  echo "$1" >&2
  if [ -n "$notify_url" ]; then
    curl -fsS -m 15 -H "Title: hv backup" -d "$1" "$notify_url" >/dev/null || true
  fi
  exit 1
}

# Use the images that run now: on staging auto-deploy.sh starts the commit
# it records there and ignores TAG in .env. An exported TAG wins over both.
deployed=$(cat "${HV_STATE_DIR:-/var/lib/hv}/deployed-commit" 2>/dev/null || true)
if [ -z "${TAG:-}" ] && [ -n "$deployed" ]; then
  export TAG="sha-${deployed:0:7}"
fi

[ -n "$url" ] || fail "Database backup: BACKUP_DATABASE_URL is missing in .env."
[ -n "$bucket" ] || fail "Database backup: BACKUP_S3_BUCKET is missing in .env."

# The URL goes in through the environment, not the command line.
if ! file=$(DATABASE_URL="$url" docker run --rm -e DATABASE_URL \
    -v "$repo/infra/docker/db-ca.pem:/etc/hv/db-ca.pem:ro" \
    -v "$repo/infra/scripts:/s:ro" -v "$dir:/backups" \
    postgres:17 /s/backup.sh /backups); then
  fail "Database backup failed: pg_dump did not finish. Log: journalctl -u hv-backup"
fi
name=$(basename "$file")
# The api image runs as user node and cannot enter the root-only $dir, so it
# gets just this file.
chmod 644 "$dir/$name"

if ! docker compose -f "$repo/infra/docker/compose.deploy.yaml" --env-file "$env_file" \
    run --rm --no-deps -e BACKUP_S3_BUCKET="$bucket" -v "$dir/$name:/backups/$name:ro" \
    api node /app/infra/scripts/upload-backup.mjs "/backups/$name"; then
  fail "Database backup: $name was written but not uploaded. Log: journalctl -u hv-backup"
fi

find "$dir" -name 'hv-*.dump' -mtime +7 -delete
echo "ok: $name"
