#!/usr/bin/env bash
# Restores a backup from deploy/backup.sh into the running database, then revokes every session.
# Usage: deploy/restore.sh <file.dump | file.dump.age> --yes
# With an .age file, set AGE_IDENTITY to the identity file that decrypts it. To roll back a release,
# set WHISPR_API_IMAGE in deploy/.env to the previous image first: migrate and api start from it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
file="${1:?usage: restore.sh <backup> --yes}"
[ "${2:-}" = "--yes" ] || { echo "Refusing without --yes: this replaces all data in the whispr database." >&2; exit 1; }
[ -f "$file" ] || { echo "No such file: $file" >&2; exit 1; }
case "$file" in
  *.age) [ -n "${AGE_IDENTITY:-}" ] || { echo "Set AGE_IDENTITY to decrypt $file" >&2; exit 1; }
         command -v age > /dev/null || { echo "age is not installed" >&2; exit 1; } ;;
esac
compose() { docker compose -f "$here/compose.yaml" --env-file "$here/.env" "$@"; }
dump() {
  case "$file" in
    *.age) age -d -i "$AGE_IDENTITY" "$file" ;;
    *) cat "$file" ;;
  esac
}

echo "Checking the backup can be read in full..."
dump | compose exec -T -u postgres db pg_restore -f /dev/null

echo "Stopping API (clients keep their outboxes and retry)..."
compose stop api
trap 'echo "RESTORE FAILED. The API is stopped and sessions from the backup may not be revoked; fix the error and rerun restore.sh before starting the API." >&2' ERR
dump | compose exec -T -u postgres db pg_restore -U postgres -d whispr --clean --if-exists --single-transaction --exit-on-error
# Revocations and sign-outs made after the backup are lost by the restore. Forcing every
# session to sign in again closes that window for sessions; see README for devices.
compose exec -T -u postgres db psql -X -v ON_ERROR_STOP=1 -U postgres -d whispr \
  -c "UPDATE whispr_app.sessions SET revoked_at = now() WHERE revoked_at IS NULL"
compose run --rm migrate
compose up -d --wait api
trap - ERR
echo "Restore complete. Follow the post-restore checklist in deploy/README.md."
