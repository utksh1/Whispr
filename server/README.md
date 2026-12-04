# Whispr Server

Express/Socket.IO service used only by the **local `/demo` test harness**. The production `/app` path uses Supabase Auth, PostgreSQL/PostgREST with RLS, and Supabase Realtime. Atomic key-rotation RPC wiring and database policy changes are pending release gates. This server is not the production messaging backend.

## Implemented demo stack

Node.js, Express, Socket.IO, Zod, Helmet, CORS, dotenv and repository adapters for **filesystem** (configured default), **memory** and **PostgreSQL**. The PostgreSQL adapter contains schema/runtime issues and should not be assumed production-ready.

The filesystem adapter serializes mutations, writes a permission-restricted temporary file, flushes it, and atomically renames it over the data file. A failed write is propagated to the request handler and the in-memory mutation is rolled back; repository reads wait for pending writes. Startup ignores only a missing data file—other read or parse failures stop startup rather than silently starting with empty data.

## Current routes

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/auth/register`, `/auth/login` | Demo account JWT issuance |
| GET | `/auth/me` | Authenticated account |
| PUT | `/me/public-key` | Active public key |
| PUT/GET | `/me/private-key-backup` | Legacy encrypted keyring backup |
| GET | `/users`, `/users/:username/public-key`, `/keys/:keyId` | Discovery and public key lookup |
| GET/POST | `/conversations/:peerUsername/messages` | Server-retained demo ciphertext history |
| POST | `/messages/:messageId/tamper` | **Demo-only** when enabled |

OpenAPI: `http://127.0.0.1:4000/openapi.json`; Swagger UI: `http://127.0.0.1:4000/docs`. Socket.IO uses JWT auth at handshake and broadcasts encrypted message events. Incoming handshakes are rate-limited by IP, and Socket.IO rejects packets larger than `SOCKET_MAX_HTTP_BUFFER_SIZE`.

## Start for isolated development

```bash
npm install
cp .env.example .env
# Edit .env: set a strong unique JWT_SECRET, disable demo tools when not testing them
npm start
```

Health: `curl http://127.0.0.1:4000/health`.

**Local-only boundary:** this Express service refuses startup when `NODE_ENV=production` and the entry point always binds to `127.0.0.1`. Do not publish or proxy that listener. Tampering tools are off by default, require `NODE_ENV=development` and `ENABLE_DEMO_TOOLS=true`, and are omitted from OpenAPI when disabled.

**JWT secret requirement:** the server now fails startup if `JWT_SECRET` is missing, shorter than 32 UTF-8 bytes, or an obvious low-diversity or example value. These checks are not an entropy guarantee. Generate a unique secret with `openssl rand -hex 32` and place it in the server environment. The example file intentionally leaves the value blank. On rotation, update the secret on all instances together; existing signed sessions will be invalid and users will need to sign in again. Never reuse a secret across environments.

Supported configuration includes `PORT`, `CLIENT_ORIGIN`, `JWT_SECRET`, `TOKEN_TTL_SECONDS`, `ENABLE_DEMO_TOOLS`, `STORAGE_DRIVER`, `STORAGE_PATH`, `DATABASE_URL`, optional `DATABASE_CA_CERT` (path to a PEM CA bundle), and `DISABLE_REALTIME`. PostgreSQL connections always verify the server certificate and hostname. Use a CA bundle issued by your database provider when it is not trusted by the system CA store; an invalid/untrusted certificate must fail the connection. Do not disable verification to work around certificate errors. `DATABASE_URL` must use a PostgreSQL TCP URI. Provider URLs with `sslmode=require` or `sslmode=verify-full` use the same strict verification; other modes and TLS file query options are rejected. Use `DATABASE_CA_CERT` for a custom CA bundle. `application_name` is also accepted; remove unsupported query options.

Rate and payload controls are configurable with `AUTH_RATE_LIMIT` / `AUTH_RATE_WINDOW_MS` (register and login, per IP), `USER_SEARCH_RATE_LIMIT` / `USER_SEARCH_RATE_WINDOW_MS` (user search, per account), `MESSAGE_RATE_LIMIT` / `MESSAGE_RATE_WINDOW_MS` (message sends, per account), `SOCKET_HANDSHAKE_RATE_LIMIT` / `SOCKET_HANDSHAKE_RATE_WINDOW_MS` (Socket.IO handshakes, per IP), `JSON_BODY_LIMIT` (Express JSON body size) and `SOCKET_MAX_HTTP_BUFFER_SIZE` (Socket.IO packet bytes). Defaults are 10 auth requests per 15 minutes, 60 searches per minute, 30 message sends per minute, 20 socket handshakes per minute, 64 KB HTTP JSON bodies and 1 MB Socket.IO packets. HTTP throttling returns `429` with `error: "rate_limit_exceeded"` and `Retry-After`; oversized HTTP JSON returns `413` with `error: "payload_too_large"`.

**Deployment note:** rate-limit counters are in process memory. They are suitable for this single-process demo server, but do not coordinate across multiple instances or survive restarts. A horizontally scaled deployment must use a shared atomic store (for example Redis) and must configure trusted proxy handling correctly before relying on client IP limits. The server does not trust arbitrary `X-Forwarded-For` headers.


Tests:

```bash
npm test
```

Current automated tests do not establish secure end-to-end sessions, legacy Supabase RLS or new self-hosted API authorization and retention guarantees.

## Scalability and caching module contracts (TARGET / NOT IMPLEMENTED)

Initial production design: one modular backend with independently bounded identity/directory, durable mailbox, stateless realtime and encrypted-media authorization modules. PostgreSQL remains authoritative for pending encrypted envelopes, idempotency/ACK, device revocation and notification-outbox records.

**Optional Redis** provides ephemeral gateway routing/presence, allowlisted public metadata cache and isolated rate-limit counters; its outage cannot delete queued ciphertext or disable high-risk abuse protections. Realtime notifications are only hints; clients fetch mailbox state by authenticated cursor.

Support bounded connection/request/queue quotas, `429`/`503` backpressure, retention workers, attachment direct-to-private-object-storage flow, privacy-safe metrics and crash/reconnect/load tests. Defer sharding, partitioning and multi-region writers until actual throughput warrants them.

Read [Scalability and Caching](../Docs/13_Scalability_and_Caching.md) for proposed TTLs, SLO candidates and security/failure matrix.

## Self-hosted Whispr backend modules (TARGET / NOT IMPLEMENTED)

**New production responsibility:** Whispr owns all authenticated API/controller logic. The current Express server serves `/demo`; do **not** expose demo tampering/admin routes or reuse the demo signing secret in production.

Target modules in `server/src/modules/`: `auth` (direct Google OIDC verification and stable account mapping), `devices` (enrollment/revocation), `keys` (signed public bundles/prekeys), `mailbox` (pending encrypted envelope API, idempotent ACK), `realtime` (Socket.IO hints), `media` (authorized encrypted file capabilities), `recovery` (opaque E2EE backups). `workers` handle transactional notification outbox, mailbox expiry and media cleanup.

Target infrastructure: **private cloud-managed or self-operated PostgreSQL** with `accounts`, verified `account_identities(issuer,subject)`, device/key tables, `delivery_keys` ledger, `pending_envelopes` ciphertext and `mailbox_events` outbox; backend-owned Google OIDC integration, private cloud object storage or an S3-compatible alternative, with optional managed Redis. No target Supabase runtime and no direct browser DB access.

Use Docker Compose for isolated dev, TLS/secret isolation and restore drills for production. These modules/paths are **planned**, not in the current codebase. See [Self-Hosted Backend and Supabase Exit](../Docs/15_Self_Hosted_Backend_and_Supabase_Exit.md).

## Cloud runtime option (TARGET / NOT DEPLOYED)

Whispr-controlled Node.js controllers, Socket.IO gateways and workers can run on a cloud container platform (AWS ECS/Fargate is one example). Google OIDC credentials and the Whispr session implementation belong only in the protected backend environment. Private **cloud-managed PostgreSQL**, private ciphertext object storage (e.g. S3) and optional managed Redis are acceptable; Whispr still owns authentication policy, schema, device authorization and delivery protocol, and Supabase is not part of the future runtime.

Use container/IaC reviews, private networking and IAM roles, TLS, secret management, database backup/restore drills, media capability tests, gateway reconnect catch-up and cost alerts. See [Cloud Hosting and Deployment](../Docs/16_Cloud_Hosting_and_Deployment.md).

## Render and optional Cloudflare R2 deployment (TARGET)

The future hardened API and Socket.IO gateway will use a portable always-on container with standard private PostgreSQL. Render is one reference host; clients authenticate through direct Google OIDC, not a required separately hosted identity broker. The current `/demo` service is **not** the production backend and refuses to start in production. Deploy only the Next.js `client/` for the current product and configure the Supabase project/migrations separately. Implement mailbox/ACK transactional workers and test recovery after Render restarts. Separate workers and add **Render Key Value** only after measured need.

**Text-only Whispr does not require object storage**. When media ships, configure the Render Media Controller with **server-only Cloudflare R2 credentials**, a private bucket, per-device authorization, size/expiry limits, short-lived R2 S3 presigned URLs and orphan cleanup. Keep the API functional when media is feature-disabled. Never save shared attachments to the Render filesystem or require AWS S3.

See [Vercel + Render + Optional R2](../Docs/17_Render_Vercel_R2_Deployment.md). All these are **planning documents**, not deployed features.

## Target role (planned, NOT implemented)

Evolve toward a self-hosted modular backend hosting authenticated device directory/key bundles, per-device encrypted mailboxes, ACK/expiration, Whispr-controlled Socket.IO wake-up and private S3-compatible ciphertext media APIs. Long-term chat history and decryption remain on endpoint devices. Keep or retire `/demo` behind explicit isolation; do not treat this design as a shipped API.

Do not add a permanent server-side messages archive to the target architecture or advertise browser-independent identity verification without client key pinning.

See [Architecture](../Docs/04_System_Architecture.md), [API](../Docs/09_API_Design.md), [Database](../Docs/08_Database_Design.md), [Roadmap](../Docs/10_Development_Roadmap.md).

### Staged profile privacy release

Before deploying profile grants, verify the repository's earlier Supabase migrations pass against both a clean disposable database and a representative upgrade fixture. Stage the following releases separately:

1. Apply the additive `20261203155900_add_profile_public_key_compat.sql` only. This makes the existing `public_key` projection usable on baseline schemas while preserving existing populated values. Do not use a deployment that automatically applies the restrictive migration in this step.
2. Deploy the client with explicit profile projections. Smoke test sign-in, discovery, profile creation/key publishing, backup flags, and profile change subscriptions. Verify email is sourced from the authenticated account, never from a browser-visible profile. Retire stale app bundles that select all profile columns before changing grants.
3. Apply `20261203160000_restrict_profile_email_reads.sql`, then run `cd server && supabase test db supabase/tests/profile_privacy.test.sql` against the disposable local target from the repo root. Confirm allowed directory reads and private-email denials as actual PostgREST roles in staging, and inspect profile realtime event payloads for absence of email if profile changes are published.

Do not fall back to regranting browser email access as a routine deployment rollback. If the restrictive migration is already deployed, roll the app forward to the compatible projection instead of deploying a previous wildcard client.
### Filesystem adapter durability

The filesystem adapter is for a single local process. It loads its snapshot once per repository instance (restart to reload), serializes mutations, synchronizes each private temporary file before atomic replacement, and rejects persistence errors. Initialization fails closed if the snapshot cannot be read or parsed. There is no cross-process writer lock or parent-directory synchronization, so do not share a snapshot across replicas or assume the last rename survives power loss. Use a transactional database for multi-process or crash-durability requirements.
