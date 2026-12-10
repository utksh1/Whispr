#!/bin/sh
# Runs a command against a throwaway PostgreSQL 16 container provisioned exactly like
# production (db/provision.sql via db/init.sh), plus a throwaway S3-compatible store (SeaweedFS)
# for encrypted media, exported as MEDIA_S3_*. Both containers and their data are removed on exit.
# Usage: scripts/with-test-db.sh node --test test/messaging.test.js
set -eu
cd "$(dirname "$0")/.."
name="whispr-test-db-$$"
gen() { openssl rand -hex 24; }
POSTGRES_PASSWORD=$(gen); DB_MIGRATOR_PASSWORD=$(gen); DB_RUNTIME_PASSWORD=$(gen)
export DB_MIGRATOR_PASSWORD DB_RUNTIME_PASSWORD
MEDIA_S3_ACCESS_KEY_ID=$(gen); MEDIA_S3_SECRET_ACCESS_KEY=$(gen)
cleanup() { docker rm -f "$name" "$name-s3" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

docker run -d --name "$name" -p 127.0.0.1::5432 \
  -e POSTGRES_DB=whispr -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
  -e DB_MIGRATOR_PASSWORD -e DB_RUNTIME_PASSWORD \
  -v "$PWD/db/init.sh:/docker-entrypoint-initdb.d/00-whispr.sh:ro" \
  -v "$PWD/db/provision.sql:/opt/whispr/provision.sql:ro" \
  postgres:16-bookworm >/dev/null

# The S3 credentials reach the container as an environment variable, never as a mounted file.
s3_identity="{\"identities\":[{\"name\":\"whispr\",\"credentials\":[{\"accessKey\":\"$MEDIA_S3_ACCESS_KEY_ID\",\"secretKey\":\"$MEDIA_S3_SECRET_ACCESS_KEY\"}],\"actions\":[\"Read\",\"Write\",\"List\",\"Admin\"]}]}"
docker run -d --name "$name-s3" -p 127.0.0.1::8333 -e S3_IDENTITY="$s3_identity" --entrypoint sh \
  chrislusf/seaweedfs:3.97 -c 'printf "%s" "$S3_IDENTITY" > /tmp/s3.json && exec weed server -dir=/data -ip=127.0.0.1 -ip.bind=127.0.0.1 \
    -s3 -s3.ip.bind=0.0.0.0 -s3.port=8333 -s3.config=/tmp/s3.json -master.volumeSizeLimitMB=64 -volume.max=4 \
    -master.electionTimeout=1s -master.raftHashicorp -master.raftBootstrap' >/dev/null

for _ in $(seq 1 60); do
  # The entrypoint restarts the server after init scripts; wait for the final, TCP-listening one.
  if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d whispr >/dev/null 2>&1 &&
     docker exec "$name" psql -h 127.0.0.1 -U postgres -d whispr -Atc \
       "SELECT rolcanlogin FROM pg_roles WHERE rolname='whispr_runtime'" 2>/dev/null | grep -q t; then
    break
  fi
  sleep 1
done

MEDIA_S3_ENDPOINT="http://127.0.0.1:$(docker port "$name-s3" 8333/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 60); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$MEDIA_S3_ENDPOINT/")" != "000" ] && break
  sleep 1
done
export MEDIA_S3_ENDPOINT MEDIA_S3_ACCESS_KEY_ID MEDIA_S3_SECRET_ACCESS_KEY MEDIA_S3_BUCKET=whispr-media-test

DB_HOST=127.0.0.1
DB_PORT=$(docker port "$name" 5432/tcp | head -1 | sed 's/.*://')
export DB_HOST DB_PORT DB_NAME=whispr DB_TLS_MODE=disable \
  DB_MIGRATOR_USER=whispr_migrator DB_RUNTIME_USER=whispr_runtime
"$@"
