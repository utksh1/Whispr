#!/bin/sh
set -eu
export LC_ALL=C
: "${DB_MIGRATOR_PASSWORD:?DB_MIGRATOR_PASSWORD is required}"
: "${DB_RUNTIME_PASSWORD:?DB_RUNTIME_PASSWORD is required}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
if [ "$DB_MIGRATOR_PASSWORD" = "$DB_RUNTIME_PASSWORD" ] ||
   [ "$DB_MIGRATOR_PASSWORD" = "$POSTGRES_PASSWORD" ] ||
   [ "$DB_RUNTIME_PASSWORD" = "$POSTGRES_PASSWORD" ]; then
  echo "Database administrator, migrator and runtime passwords must differ" >&2
  exit 1
fi

# psql prompts are line based. Keep development credentials single-line ASCII
# with sufficient length; the documented randomly generated hex values fit.
validate_password() {
  case "$1" in
    *[![:graph:]]*) return 1 ;;
  esac
  [ "${#1}" -ge 16 ] && [ "${#1}" -le 128 ]
}
if ! validate_password "$DB_MIGRATOR_PASSWORD" || ! validate_password "$DB_RUNTIME_PASSWORD"; then
  echo "Database role passwords must be 16 to 128 printable non-space ASCII characters" >&2
  exit 1
fi

bootstrap() {
  psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
}
bootstrap -f /opt/whispr/provision.sql

# Detach any controlling terminal so psql reads the confirmations from stdin.
# psql prepares SCRAM verifiers client-side: raw passwords never enter SQL.
set_role_password() {
  printf '%s\n%s\n' "$2" "$2" |
    PGOPTIONS='-c password_encryption=scram-sha-256' setsid --wait \
      psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\\password $1"
}
set_role_password whispr_migrator "$DB_MIGRATOR_PASSWORD"
set_role_password whispr_runtime "$DB_RUNTIME_PASSWORD"
bootstrap -c 'BEGIN; ALTER ROLE whispr_migrator LOGIN; ALTER ROLE whispr_runtime LOGIN; COMMIT;'
