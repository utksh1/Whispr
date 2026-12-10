#!/usr/bin/env bash
# Logical backup of the whispr database (custom format), optionally encrypted to an `age` recipient.
# Usage: deploy/backup.sh [output-dir]   (default deploy/backups, git-ignored). Prints the file path.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dest="${1:-$here/backups}"
umask 077
mkdir -p "$dest"
compose() { docker compose -f "$here/compose.yaml" --env-file "$here/.env" "$@"; }
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ] && ! command -v age > /dev/null; then
  echo "BACKUP_AGE_RECIPIENT is set but age is not installed" >&2; exit 1
fi

file="$dest/whispr-$(date -u +%Y%m%dT%H%M%SZ).dump"
partial="$file.partial"
# Never leave a half-written or unencrypted copy behind on failure.
trap 'rm -f "$partial" "$file.age.partial"' EXIT
compose exec -T -u postgres db pg_dump -U postgres -d whispr --format=custom --compress=9 > "$partial"
# Read the whole archive back (not just its table of contents) to catch truncation.
compose exec -T -u postgres db pg_restore -f /dev/null < "$partial"
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  age -r "$BACKUP_AGE_RECIPIENT" -o "$file.age.partial" "$partial"
  mv "$file.age.partial" "$file.age"
  file="$file.age"
else
  mv "$partial" "$file"
  echo "warning: BACKUP_AGE_RECIPIENT is not set; $file is unencrypted" >&2
fi
echo "$file"
