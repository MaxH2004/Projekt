#!/usr/bin/env bash
# Writes a compressed dump of the database to the given directory, named by
# time. Run regularly (e.g. daily from cron) and copy the file off the
# machine; see docs/OPERATIONS.md.
#
#   DATABASE_URL=postgres://hv_backup:...@host/hv backup.sh /var/backups/hv
#
# Connect as hv_backup (infra/scripts/create-roles.sql): row-level security
# lets it read all rows (migration 0022), and it can change nothing. It does
# not bypass row-level security, hence --enable-row-security.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL must be set}"
target="${1:?usage: backup.sh <directory>}"
mkdir -p "$target"
file="$target/hv-$(date -u +%Y%m%dT%H%M%SZ).dump"
dump_dbname="$DATABASE_URL"
if [[ "$DATABASE_URL" =~ ^([^:]+://[^/:@]+):([^@]+)@(.+)$ ]]; then
  # Pass the password through PGPASSWORD instead of /proc/<pid>/cmdline.
  export PGPASSWORD="$(printf '%b' "${BASH_REMATCH[2]//%/\\x}")"
  dump_dbname="${BASH_REMATCH[1]}@${BASH_REMATCH[3]}"
fi
pg_dump --dbname="$dump_dbname" --format=custom --enable-row-security --no-password --file="$file"
echo "$file"
