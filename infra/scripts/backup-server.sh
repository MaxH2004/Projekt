#!/usr/bin/env bash
# Backup on a server running the Compose stack: a database dump (as hv_backup,
# with the postgres:16 tools, so dump and server versions match) and an
# archive of the uploaded files. Keeps 14 days. Run by cron (setup-server.sh):
#
#   bash infra/scripts/backup-server.sh /var/backups/hv
#
# Copy the directory off the server as well (e.g. to STACKIT object storage);
# a backup on the same machine does not survive the machine.
set -euo pipefail
target="${1:?usage: backup-server.sh <directory>}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
compose=(docker compose -f "$repo/infra/docker/compose.yaml" -f "$repo/infra/docker/compose.server.yaml" --env-file "$repo/infra/docker/.env")
mkdir -p "$target"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

# The hv_backup password from the stack's .env, without printing it.
backup_password="$(grep -E '^HV_BACKUP_PASSWORD=' "$repo/infra/docker/.env" | cut -d= -f2- | tr -d "'\"")"

"${compose[@]}" exec -T -e PGPASSWORD="$backup_password" postgres \
  pg_dump --format=custom --no-password --username=hv_backup --host=127.0.0.1 hv > "$target/hv-$stamp.dump"

"${compose[@]}" run --rm --no-deps -T --entrypoint tar api -C /data -czf - files > "$target/files-$stamp.tar.gz"

find "$target" -name 'hv-*.dump' -mtime +14 -delete
find "$target" -name 'files-*.tar.gz' -mtime +14 -delete
echo "$target/hv-$stamp.dump $target/files-$stamp.tar.gz"
