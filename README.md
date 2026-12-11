# Whispr

**A personal project exploring end-to-end encrypted, local-first one-to-one messaging.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

> **Status:** under active development and **not production-ready**. The browser client and API are implemented and tested together against PostgreSQL with a local OIDC provider. Live Google staging verification and independent security review are pending.

## How it works

```
 Browser (Next.js)                         Whispr API (Node.js)                 PostgreSQL
 ─────────────────                         ────────────────────                 ──────────
 device keys               ──HTTPS──▶      auth · profiles · devices    ──▶     accounts, devices,
 IndexedDB history, outbox                 mailbox · realtime · sweeper          prekeys, receipts,
 HPKE seal / open          ◀──WSS hints──  (one process, N replicas)     ◀──     pending ciphertext
                                                    ▲  LISTEN/NOTIFY
                           Google OIDC ─────────────┘
```

* **Sign-in and identity are separate.** Google proves that someone controls an account. An **account identity key** certifies each device, and contacts pin that key, show safety numbers and warn when it changes. Signing in again preserves the established identity. An explicit reset revokes the old devices and changes the identity contacts see.
* **Encryption:** every message is sealed separately to each recipient device with **HPKE** (RFC 9180, P-256/AES-256-GCM) under that device's signed, rotating prekey. The sender's device signs each envelope.
* **Pending-only mailbox:**
  * The server retains each device’s pending ciphertext until that device acknowledges a local save. Delivery receipts are tracked separately.
  * Unacknowledged mail expires after 14 days.
  * Sends are idempotent.
  * The server rejects a send whose list of recipient devices is stale, so no device is silently skipped.
* **Realtime is a hint.** Socket.IO only says "check your mailbox", so a missed hint loses nothing. PostgreSQL `NOTIFY` fans hints out across replicas, so there is no Redis.
* **The server handles ciphertext and public keys.** It also sees routing metadata such as account IDs, timing and envelope sizes.
* **Pairing and recovery.** Pairing authorizes a new browser. An encrypted recovery file and its separate key can restore the existing account identity. Identity recovery does not restore conversation history; pairing can optionally copy encrypted history to a new device.

The full design, threat model and protocol are in [Docs/SYSTEM_DESIGN.md](./Docs/SYSTEM_DESIGN.md).

## Status

| Area | State |
|---|---|
| API: accounts, directory, devices (enrollment, pairing, recovery, reset, revocation), prekeys, mailbox, receipts, realtime, expiry | **Done**, with integration tests against real PostgreSQL |
| Shared protocol modules (canonical signing, HPKE envelopes, safety numbers) | **Done**, with shared signing vectors and HPKE envelope tests |
| Load baseline and alert thresholds | **Done** for a single host: [SCALABILITY_BASELINE.md](./Docs/SCALABILITY_BASELINE.md) |
| CI and reference deployment (Caddy, TLS-only Postgres, backups) | **Done**: [deploy/](./deploy/README.md) |
| Browser client on the new API | **Implemented**, including sign-in, device setup and pairing, messaging with offline queuing, encrypted local history, unread counts, safety numbers, contacts, activity, settings, recovery and archive import. Covered by a browser integration test. |
| Background alerts (Web Push, content-free) | **Done**, optional per deployment (`WEB_PUSH_*` keys), with unit and PostgreSQL tests |
| Per-message forward secrecy (ratchet) | **Not yet**: prekey rotation gives only coarse forward secrecy ([#5](https://github.com/utksh1/Whispr/issues/5)) |
| History copy to newly paired devices (end-to-end encrypted, compressed) | **Done**, with unit, PostgreSQL and browser tests |
| Encrypted media (photos, video, files up to 25 MB; images compressed and stripped of metadata) | **Done**, optional per deployment (`MEDIA_S3_*`), with unit, PostgreSQL + S3 and browser tests |
| One-to-one voice and video calls (WebRTC, signed signalling, optional coturn relay) | **Done**, with unit, PostgreSQL and browser tests (a real video call between two devices) |
| Groups, native apps | Not started |
| Legacy Supabase data | Supported exports can be imported as read-only local archives ([client guide](./client/README.md)). Hosted decommissioning is a separate step ([runbook](./Docs/LEGACY_SUPABASE_DECOMMISSION.md)). |

## Repository

```text
api/       Node.js API, SQL migrations, tests, load driver, local mock OIDC provider
client/    Next.js web client; client/src/lib/whispr holds the protocol modules the API tests also use
deploy/    Reference production deployment (Compose + Caddy) and runbook
Docs/      Architecture, security evaluation, scalability and legacy operations
```

## Run it locally

You need Node.js 24 and Docker. These commands use a throwaway Postgres and a local stand-in for Google, so you don't need accounts or secrets.

```sh
# Terminal 1: local OIDC provider (stands in for Google)
cd api && npm ci && npm run dev:mock-oidc

# Terminal 2: API on a throwaway Postgres container (deleted on exit)
cd api && NODE_ENV=development HOST=127.0.0.1 PORT=8080 OIDC_ISSUER=http://127.0.0.1:9090 GOOGLE_CLIENT_ID=whispr-local GOOGLE_CLIENT_SECRET=whispr-local-secret \
  WHISPR_API_ORIGIN=http://127.0.0.1:8080 WHISPR_WEB_ORIGIN=http://127.0.0.1:3000 \
  scripts/with-test-db.sh sh -c 'node src/migrate.js && exec node src/server.js'

# Terminal 3: web client
cd client && npm ci && NEXT_PUBLIC_WHISPR_API_ORIGIN=http://127.0.0.1:8080 npm run dev -- --hostname 127.0.0.1
```

Open [Whispr](http://127.0.0.1:3000/app), click **Continue with Google**, and enter a test name such as `alice` in the local provider's **Subject** field. To simulate two users, use two browser profiles. API settings are listed in [api/README.md](./api/README.md), and client details are in [client/README.md](./client/README.md).

## Tests

| Command (directory) | What it covers |
|---|---|
| `npm test` (`api/`) | Config, HTTP and protocol unit tests (shared vectors, client-signed statements verified by the server) |
| `npm run test:integration` (`api/`) | Devices, pairing, messaging, revocation, isolation, expiry, sockets and CSRF on a throwaway Postgres |
| `npm run test:db` (`api/`) | Migrations, role separation and readiness grants |
| `scripts/with-test-db.sh node load/run.js --users 200` (`api/`) | Load baseline; fails on any lost or unacknowledged message |
| `npm test`, `npm run lint`, `npm run build` (`client/`) | Client unit tests, lint and production build |
| `WHISPR_BROWSER_DB=1 sh scripts/with-test-db.sh node --test ../client/browser-tests/messaging.browser.cjs` (`api/`) | Chromium end-to-end tests against the real API and disposable PostgreSQL using a local OIDC provider |

Install Chromium with `npx playwright install chromium` in `client/` before running the browser test. CI also runs a smaller load regression, a container smoke test and the reference deployment behind HTTPS.

## Deploying

[deploy/README.md](./deploy/README.md) covers the whole process: DNS, the Google OAuth client, secrets, Caddy (HTTPS/WSS), TLS-only PostgreSQL, health probes, log redaction, upgrades and rollback, and backup and restore. The client can run on Vercel or on the same host with the Compose `web` profile. Use same-site HTTPS origins for the client and API so the browser can send the session cookie.

## Documentation

| Topic | Document |
|---|---|
| Architecture, threat model, keys, protocol, API, delivery | [Docs/SYSTEM_DESIGN.md](./Docs/SYSTEM_DESIGN.md) |
| Capacity, thresholds and when to scale | [Docs/SCALABILITY_BASELINE.md](./Docs/SCALABILITY_BASELINE.md) |
| Forward secrecy evaluation (#5) | [Docs/17_Forward_Secrecy_Protocol_Evaluation.md](./Docs/17_Forward_Secrecy_Protocol_Evaluation.md) |
| Retiring the Supabase deployment (#41) | [Docs/LEGACY_SUPABASE_DECOMMISSION.md](./Docs/LEGACY_SUPABASE_DECOMMISSION.md) |
| Documentation index | [Docs/README.md](./Docs/README.md) |

## Contributing and security reports

Read [CONTRIBUTING.md](./CONTRIBUTING.md). For changes to authentication, keys, the protocol or retention, state what is implemented, what the PR changes, and which negative tests cover it. Report vulnerabilities privately to the maintainers, never in a public issue, and don't include real user data or key material.

## License

[MIT](./LICENSE)
