#!/bin/sh
# Runs a command against a throwaway PostgreSQL 16 container provisioned exactly like
# production (db/provision.sql via db/init.sh). The container and its data are removed on exit.
# Usage: scripts/with-test-db.sh node --test test/messaging.test.js
set -eu
cd "$(dirname "$0")/.."
name="whispr-test-db-$$"
gen() { openssl rand -hex 24; }
POSTGRES_PASSWORD=$(gen); DB_MIGRATOR_PASSWORD=$(gen); DB_RUNTIME_PASSWORD=$(gen)
export DB_MIGRATOR_PASSWORD DB_RUNTIME_PASSWORD
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

docker run -d --name "$name" -p 127.0.0.1::5432 \
  -e POSTGRES_DB=whispr -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
  -e DB_MIGRATOR_PASSWORD -e DB_RUNTIME_PASSWORD \
  -v "$PWD/db/init.sh:/docker-entrypoint-initdb.d/00-whispr.sh:ro" \
  -v "$PWD/db/provision.sql:/opt/whispr/provision.sql:ro" \
  postgres:16-bookworm >/dev/null

for _ in $(seq 1 60); do
  # The entrypoint restarts the server after init scripts; wait for the final, TCP-listening one.
  if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d whispr >/dev/null 2>&1 &&
     docker exec "$name" psql -h 127.0.0.1 -U postgres -d whispr -Atc \
       "SELECT rolcanlogin FROM pg_roles WHERE rolname='whispr_runtime'" 2>/dev/null | grep -q t; then
    break
  fi
  sleep 1
done

DB_HOST=127.0.0.1
DB_PORT=$(docker port "$name" 5432/tcp | head -1 | sed 's/.*://')
export DB_HOST DB_PORT DB_NAME=whispr DB_TLS_MODE=disable \
  DB_MIGRATOR_USER=whispr_migrator DB_RUNTIME_USER=whispr_runtime
"$@"
