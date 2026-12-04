#!/bin/sh
set -eu
: "${DB_MIGRATOR_PASSWORD:?DB_MIGRATOR_PASSWORD is required}"
: "${DB_RUNTIME_PASSWORD:?DB_RUNTIME_PASSWORD is required}"
if [ "$DB_MIGRATOR_PASSWORD" = "$DB_RUNTIME_PASSWORD" ] ||
   [ "$DB_MIGRATOR_PASSWORD" = "$POSTGRES_PASSWORD" ] ||
   [ "$DB_RUNTIME_PASSWORD" = "$POSTGRES_PASSWORD" ]; then
  echo "Database administrator, migrator and runtime passwords must differ" >&2
  exit 1
fi
exec psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /opt/whispr/provision.sql
