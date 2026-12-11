# Whispr portable API foundation

The Whispr API handles authentication, device registration, encrypted delivery, and realtime notifications. It uses standard PostgreSQL and a non-root OCI image. It always exposes `GET/HEAD /livez` and `GET/HEAD /readyz`. The API requires Google sign-in configuration and migration `0003`. The Next.js client uses this API for accounts, devices, messaging and recovery.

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

Build from this directory with `docker build -t whispr-portable-api .`. As a database administrator, connect to an **empty, dedicated** PostgreSQL 16+ database with `psql -X -v ON_ERROR_STOP=1 -d <dedicated-db>`. At the psql prompt, run:

```sql
\i db/provision.sql
SET password_encryption = 'scram-sha-256';
\password whispr_migrator
\password whispr_runtime
BEGIN;
ALTER ROLE whispr_migrator LOGIN;
ALTER ROLE whispr_runtime LOGIN;
COMMIT;
```

Use different high-entropy secrets in the hidden password prompts. The SQL file creates both roles with login disabled; only enable login after both passwords have been set. The psql prompts create SCRAM verifiers without sending raw passwords in SQL. Use a dedicated PostgreSQL cluster per environment, or have a database administrator scope the two cluster-wide roles to the Whispr database. Never run this bootstrap against a shared or existing Whispr/Supabase database.

Run a one-shot container from the image with command `node src/migrate.js` and the migration environment. Only after it exits successfully, start the image with its default command and runtime environment. Pass secrets with your container host's secret injection, not image layers or source control. Run migrations again with every release that introduces schema changes; an already-applied, unchanged migration is a no-op. Applied migrations are immutable and checksum-checked. Use a new numbered SQL file for each change; keep it transactional and grant runtime access explicitly. Back up the database before applying new migrations.

| Setting | Where | Purpose |
| --- | --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Both | Private TCP endpoint; default port 5432 |
| `DB_MIGRATOR_USER`, `DB_MIGRATOR_PASSWORD` | Migration only | Schema owner; cannot create databases or roles |
| `DB_RUNTIME_USER`, `DB_RUNTIME_PASSWORD` | Runtime only | App connection; initially only reads migration metadata |
| `DB_TLS_MODE` | Both | `verify-full` by default; certificate chain and configured hostname are verified as in #7. The production image rejects `disable`. |
| `DB_CA_FILE` | Both, optional | Absolute path to a mounted PEM CA bundle for private CAs |
| `HOST`, `PORT` | Runtime only | Listen address and port; defaults to `0.0.0.0:8080` |

Keep PostgreSQL on a private network and restrict access to the two roles. Do not expose the local Compose stack publicly. On a hosted deployment, put the API behind an HTTPS reverse proxy and stop routing new requests before sending SIGTERM. Use `/livez` for process checks and `/readyz` for traffic admission; readiness returns 503 when the database is unavailable, the runtime role cannot use the application schema, or the migration history differs. The API drains on SIGTERM/SIGINT with a 10-second deadline; set the container stop grace period higher.

## Verification

`npm ci && npm test` runs configuration, manifest, HTTP and protocol tests (the shared canonical-JSON vectors, and client-signed statements verified by the server). `npm run test:integration` starts a throwaway Postgres container (`scripts/with-test-db.sh`) and drives real browser protocol modules through devices, pairing, messaging, revocation, expiry, sockets and CSRF. `scripts/with-test-db.sh node --no-warnings load/run.js --users 200 --messages 20` reproduces the load baseline in [Docs/SCALABILITY_BASELINE.md](../Docs/SCALABILITY_BASELINE.md). `npm run test:db` requires a freshly provisioned disposable database and both role credentials; it deliberately changes a migration checksum and removes its disposable application schema to test failure behavior, so **never point it at a shared or hosted database**. The Portable API CI also builds and starts the container, checks readiness before and after migrations, runs migrations twice, and verifies shutdown and Compose startup. It also runs the database regression suite against a separate fresh volume.

## Messaging API

The `/v1` endpoints (profiles, directory, devices and pairing, prekeys, mailbox, receipts) and their rules are specified in [Docs/SYSTEM_DESIGN.md §7–8](../Docs/SYSTEM_DESIGN.md). Two optional runtime settings:

| Setting | Purpose |
| --- | --- |
| `DB_POOL_MAX` | Runtime pool size, 2–100 (default 10). Each replica also holds one extra connection for `LISTEN`. |
| `OIDC_ISSUER` | Development and tests only: an alternative OIDC issuer such as `npm run dev:mock-oidc` (`http://127.0.0.1:9090`). Refused when `NODE_ENV=production`. |

## Google sign-in and Whispr sessions

Inject the Google OAuth web-client credentials into the **API server only** and configure:

| Setting | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth web client; keep the secret on the server |
| `WHISPR_API_ORIGIN` | Public API origin, e.g. `https://api.example.com` |
| `WHISPR_WEB_ORIGIN` | Exact allowed web origin and return destination, e.g. `https://app.example.com` |
| `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` | Optional. VAPID key pair for background alerts; generate with `npm run push:keys`. Leave both unset to turn push off. Changing the pair forces every browser to re-subscribe. |
| `WEB_PUSH_SUBJECT` | Required with the keys: a `mailto:` address or `https:` URL push services can contact about abuse |
| `MEDIA_S3_ENDPOINT`, `MEDIA_S3_BUCKET`, `MEDIA_S3_ACCESS_KEY_ID`, `MEDIA_S3_SECRET_ACCESS_KEY` | Optional, set together: an S3-compatible store for encrypted media (path-style URLs). Leave all unset to turn media off. Run `npm run media:setup` once (and after changing `WHISPR_WEB_ORIGIN`) to create the bucket and its CORS rule. |
| `MEDIA_S3_PUBLIC_ENDPOINT` | The store's origin as browsers reach it, when it differs from the API's (e.g. `https://media.example.com` in front of `http://media:8333`); must be HTTPS in production |
| `MEDIA_S3_REGION` | Signing region; defaults to `us-east-1` (R2 uses `auto`) |
| `STUN_URLS` | Optional, comma-separated `stun:host[:port]` URLs handed to browsers for calls |
| `TURN_URLS`, `TURN_SECRET` | Optional, set together: `turn:`/`turns:` URLs of a coturn relay and its `static-auth-secret` (32+ characters). The API derives short-lived credentials from the secret. |
| `TURN_TTL_SECONDS` | Lifetime of a TURN credential, 600-86400; default 3600 |

Use exactly those URL origins with no paths or trailing slash. Register `<WHISPR_API_ORIGIN>/auth/google/callback` exactly in Google's redirect URI settings. Use HTTPS and a same-site pair of frontend/API origins (or the same origin); unrelated sites are not supported by the Lax session cookie. HTTP loopback is allowed only outside production. The local `compose.yaml` defaults them to a loopback-only placeholder client (`http://localhost:8080` and `http://localhost:3000`). Real sign-in there needs your own Google client in `.env`; for offline development, run the API with `node src/server.js` and `OIDC_ISSUER` pointing at the mock provider (see the table above). For production, use the reference deployment in [`deploy/`](../deploy/README.md). Restart or redeploy to change these settings.

- Navigate the browser to `GET /auth/google` to start Google sign-in. The callback consumes a short-lived, single-use flow and maps the verified issuer and subject to a Whispr account. It never links by email or returns Google tokens.
- Use credentialed `GET /auth/session` to fetch the current internal account ID. API-origin cookies are host-only, HttpOnly, and Secure on HTTPS. Sessions expire after seven days and re-sign-in revokes the previous session for that browser.
- Use credentialed `POST /auth/logout` from the configured web origin with header `X-Whispr-CSRF: 1`. Logout revokes the server-side session and clears its cookie. It does not log the browser out of Google.
- Put an edge rate limit on the public auth endpoints and configure the reverse proxy to omit login callback query strings from access logs. They can contain short-lived OAuth codes and state. Do not log database bind values for auth queries; they include short-lived flow data. Socket.IO authenticates with the same session cookie and sends mailbox hints. Account recovery requires the existing identity key and a signed-in session.

### Stage the image and database together

The foundation image expects migration `0001` only. The Google sign-in foundation image expects `0002`. The current messaging image also requires `0003`. The two images cannot be rolled out concurrently against the same database across this migration. On isolated staging, record the previous image and take a PostgreSQL backup before changing the schema. Stop routing traffic to the previous image, run the new image's migrate command once, then start the new image and wait for `/readyz` before restoring traffic. Rehearse rollback on staging by restoring the pre-migration backup into a separate database and confirming the previous image becomes ready against that restored copy. Rolling back the image alone against the migrated database is not sufficient.

Before release, use a separate Google web client and an HTTPS staging origin. In a browser, verify sign-in returns to the intended staging page, session lookup returns the internal account ID, logout returns 204 and invalidates the cookie, and an unapproved web origin cannot use the session API. The checked-in tests use a local mock issuer with real signed tokens; they do not use a live Google client or modify Supabase.
