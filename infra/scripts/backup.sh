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
PGDATABASE="$DATABASE_URL" pg_dump --format=custom --enable-row-security --no-password --file="$file"
echo "$file"
