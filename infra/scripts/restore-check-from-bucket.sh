#!/usr/bin/env bash
# Staging and production: proves that the newest dump in the backup bucket
# can be restored. Downloads it (download-latest-backup.mjs, in the API
# image), starts a throwaway PostgreSQL 17 container, creates the roles there
# (create-roles.sql) and runs restore-check.sh against it; then removes the
# container and the file. Fails when the newest dump is older than two days.
# With NOTIFY_URL set, a failure is posted there. Run weekly by the timer
# from install-backup.sh; by hand:
#
#   sudo bash /opt/hv/infra/scripts/restore-check-from-bucket.sh
set -euo pipefail

repo=${HV_REPO:-/opt/hv}
env_file="$repo/infra/docker/.env"

env_value() { sed -n "s/^$1=//p" "$env_file" | tail -n 1 | sed -e "s/^'\(.*\)'$/\1/" -e 's/^"\(.*\)"$/\1/'; }
notify_url=$(env_value NOTIFY_URL)
backup_vars=(BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY)
for var in "${backup_vars[@]}"; do
  export "$var=$(env_value "$var")"
done

fail() {
  echo "$1" >&2
  if [ -n "$notify_url" ]; then
    curl -fsS -m 15 -H "Title: hv restore check" -d "$1" "$notify_url" >/dev/null || true
  fi
  exit 1
}

deployed=$(cat "${HV_STATE_DIR:-/var/lib/hv}/deployed-commit" 2>/dev/null || true)
if [ -z "${TAG:-}" ] && [ -n "$deployed" ]; then
  export TAG="sha-${deployed:0:7}"
fi

work=$(mktemp -d)
container="hv-restore-check-$$"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

args=()
for var in "${backup_vars[@]}"; do args+=(-e "$var"); done
if ! docker compose -f "$repo/infra/docker/compose.deploy.yaml" --env-file "$env_file" \
    run --rm --no-deps -T "${args[@]}" api node /app/infra/scripts/download-latest-backup.mjs >"$work/latest.dump"; then
  fail "Restore check: no recent dump could be downloaded from the backup bucket. Log: journalctl -u hv-restore-check"
fi
chmod 644 "$work/latest.dump"

# Only inside the throwaway container; it never listens outside of it.
password=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
docker run -d --name "$container" -e POSTGRES_PASSWORD="$password" \
  -v "$work:/dump:ro" -v "$repo/infra/scripts:/s:ro" postgres:17 >/dev/null
# The image starts a temporary server on the socket first; TCP answers only
# once the real one runs.
for _ in $(seq 60); do
  docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 2
done

run() { docker exec -e PGPASSWORD="$password" "$container" "$@"; }
admin_url="postgres://postgres@127.0.0.1/postgres"
if ! run psql -q -h 127.0.0.1 -U postgres -c "CREATE DATABASE hv" ||
   ! run psql -q -h 127.0.0.1 -U postgres -d hv -v owner_password="$password" -v app_password="$password" \
       -v backup_password="$password" -f /s/create-roles.sql; then
  fail "Restore check: the throwaway database could not be prepared. Log: journalctl -u hv-restore-check"
fi
if ! docker exec -e PGPASSWORD="$password" -e ADMIN_URL="$admin_url" "$container" /s/restore-check.sh /dump/latest.dump; then
  fail "Restore check FAILED: the newest dump in the backup bucket could not be restored. Log: journalctl -u hv-restore-check"
fi
