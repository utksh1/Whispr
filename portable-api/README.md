# Whispr portable API foundation

This is the standalone foundation for [Whispr #35](https://github.com/utksh1/Whispr/issues/35). It uses standard PostgreSQL and a non-root OCI image. The only routes are `GET/HEAD /livez` and `GET/HEAD /readyz`. Google sign-in, sessions, messaging, and the web-client cutover are separate steps. The existing `/app` Supabase path and legacy demo are unchanged.

## Local Compose

From this directory, copy `.env.example` to `.env` and fill all three password fields with different values (for example, generate each with `openssl rand -hex 32`). Then run:

```sh
docker compose up --build -d --wait
curl -fsS http://127.0.0.1:8080/livez
curl -fsS http://127.0.0.1:8080/readyz
docker compose run --rm migrate
docker compose down
```

The API publishes only on loopback. PostgreSQL has no published port and runs on a private network. Compose disables database TLS only for local development on that isolated network. Keep the volume for normal restarts; deleting it destroys the disposable database. The role initializer runs only when PostgreSQL initializes a new volume.

## On a plain container host

Build from this directory with `docker build -t whispr-portable-api .`. Provision an **empty, dedicated** PostgreSQL 16+ database and run `psql -X -d <dedicated-db> -f db/provision.sql` once as the database administrator. The script reads `DB_MIGRATOR_PASSWORD` and `DB_RUNTIME_PASSWORD` from the administrator's shell environment and creates `whispr_migrator` and `whispr_runtime`. Supply distinct high-entropy passwords via your secret manager. It changes privileges on the designated database, so never run it against a shared or existing Whispr/Supabase database.

Run a one-shot container from the image with command `node src/migrate.js` and the migration environment. Only after it exits successfully, start the image with its default command and runtime environment. Pass secrets with your container host's secret injection, not image layers or source control. Run migrations again with every release that introduces schema changes; an already-applied, unchanged migration is a no-op. Applied migrations are immutable and checksum-checked. Use a new numbered SQL file for each change; keep it transactional and grant runtime access explicitly. Back up the database before applying new migrations.

| Setting | Where | Purpose |
| --- | --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Both | Private TCP endpoint; default port 5432 |
| `DB_MIGRATOR_USER`, `DB_MIGRATOR_PASSWORD` | Migration only | Schema owner; cannot create databases or roles |
| `DB_RUNTIME_USER`, `DB_RUNTIME_PASSWORD` | Runtime only | App connection; initially only reads migration metadata |
| `DB_TLS_MODE` | Both | `verify-full` by default; certificate chain and configured hostname are verified as in #7. The production image rejects `disable`. |
| `DB_CA_FILE` | Both, optional | Absolute path to a mounted PEM CA bundle for private CAs |
| `HOST`, `PORT` | Runtime only | Listen address and port; defaults to `0.0.0.0:8080` |

Keep PostgreSQL on a private network and restrict access to the two roles. Do not expose the local Compose stack publicly. On a hosted deployment, put the API behind an HTTPS reverse proxy and stop routing new requests before sending SIGTERM. Use `/livez` for process checks and `/readyz` for traffic admission; readiness returns 503 when the database is unavailable or its migration history differs. The API drains on SIGTERM/SIGINT with a 10-second deadline; set the container stop grace period higher.

## Verification

`npm ci && npm test` runs configuration, manifest, and HTTP tests. `npm run test:db` requires a freshly provisioned disposable database and both role credentials; it deliberately changes a migration checksum at the end to test failure behavior, so **never point it at a shared or hosted database**. The Portable API CI also builds and starts the container, checks readiness before and after migrations, runs migrations twice, and verifies shutdown and Compose startup.
