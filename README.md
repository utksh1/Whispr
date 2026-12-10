# Whispr

**End-to-end encrypted one-to-one messaging where history lives on your devices and the server only relays ciphertext.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

> **Status:** under active development and **not production-ready**. The API is implemented and tested. The browser client is being rebuilt on it. No independent security review has been done.

## How it works

```
 Browser (Next.js)                         Whispr API (Node.js)                 PostgreSQL
 ─────────────────                         ────────────────────                 ──────────
 keys (non-extractable)    ──HTTPS──▶      auth · profiles · devices    ──▶     accounts, devices,
 local history, outbox                     mailbox · realtime · sweeper          prekeys, pending
 HPKE seal / open          ◀──WSS hints──  (one process, N replicas)     ◀──     ciphertext only
                                                    ▲  LISTEN/NOTIFY
                           Google OIDC ─────────────┘
```

* **Sign-in and identity are separate.** Google proves that someone controls an account. An **account identity key** certifies each device, and contacts pin that key, show safety numbers and warn when it changes. Signing in again cannot replace an established identity.
* **Encryption:** every message is sealed separately to each recipient device with **HPKE** (RFC 9180, P-256/AES-256-GCM) under that device's signed, rotating prekey. The sender's device signs each envelope.
* **Pending-only mailbox:**
  * The server stores a message only until the recipient device acknowledges it after saving it locally.
  * Unacknowledged mail expires after 14 days.
  * Sends are idempotent.
  * The server rejects a send whose list of recipient devices is stale, so no device is silently skipped.
* **Realtime is a hint.** Socket.IO only says "check your mailbox", so a missed hint loses nothing. PostgreSQL `NOTIFY` fans hints out across replicas, so there is no Redis.
* **The server never has plaintext or private keys.** It still sees metadata: who messages whom, when, and how big the messages are.

The full design, threat model and protocol are in [Docs/SYSTEM_DESIGN.md](./Docs/SYSTEM_DESIGN.md).

## Status

| Area | State |
|---|---|
| API: accounts, directory, devices (first, pairing, reset, revocation), prekeys, mailbox, receipts, realtime, expiry | **Done**, with integration tests against real PostgreSQL |
| Shared protocol modules (canonical signing, HPKE envelopes, safety numbers) | **Done**; client and server run the same test vectors |
| Load baseline and alert thresholds | **Done** for a single host: [SCALABILITY_BASELINE.md](./Docs/SCALABILITY_BASELINE.md) |
| CI and reference deployment (Caddy, TLS-only Postgres, backups) | **Done**: [deploy/](./deploy/README.md) |
| Browser client on the new API | **In progress** (`client/`) |
| Per-message forward secrecy (ratchet) | **Not yet**: prekey rotation gives only coarse forward secrecy ([#5](https://github.com/utksh1/Whispr/issues/5)) |
| Attachments, groups, native apps | Not started |
| Legacy Supabase data | Removed from code; the hosted project is untouched until decommissioning is approved ([runbook](./Docs/LEGACY_SUPABASE_DECOMMISSION.md)) |

## Repository

```text
api/       Node.js API, SQL migrations, tests, load driver, local mock OIDC provider
client/    Next.js web client; client/src/lib/whispr holds the protocol modules the API tests also use
deploy/    Reference production deployment (Compose + Caddy) and runbook
Docs/      Design, scalability baseline, product docs, legacy decommissioning
```

## Run it locally

You need Node.js 24 and Docker. These commands use a throwaway Postgres and a local stand-in for Google, so you don't need accounts or secrets.

```sh
# Terminal 1: local OIDC provider (stands in for Google)
cd api && npm ci && npm run dev:mock-oidc

# Terminal 2: API on a throwaway Postgres container (deleted on exit)
cd api && OIDC_ISSUER=http://127.0.0.1:9090 GOOGLE_CLIENT_ID=whispr-local GOOGLE_CLIENT_SECRET=whispr-local-secret \
  WHISPR_API_ORIGIN=http://127.0.0.1:8080 WHISPR_WEB_ORIGIN=http://127.0.0.1:3000 \
  scripts/with-test-db.sh sh -c 'node src/migrate.js && exec node src/server.js'

# Terminal 3: web client
cd client && npm ci && NEXT_PUBLIC_WHISPR_API_ORIGIN=http://127.0.0.1:8080 npm run dev -- --hostname 127.0.0.1
```

Open `http://127.0.0.1:3000`. To simulate two users, use two browser profiles. API settings are listed in [api/README.md](./api/README.md), and client details are in [client/README.md](./client/README.md).

## Tests

| Command (directory) | What it covers |
|---|---|
| `npm test` (`api/`) | Config, HTTP and protocol unit tests (shared vectors, client-signed statements verified by the server) |
| `npm run test:integration` (`api/`) | Devices, pairing, messaging, revocation, isolation, expiry, sockets and CSRF on a throwaway Postgres |
| `npm run test:db` (`api/`) | Migrations, role separation and readiness grants |
| `scripts/with-test-db.sh node load/run.js --users 200` (`api/`) | Load baseline; fails on any lost or unacknowledged message |
| `npm test`, `npm run lint`, `npm run build` (`client/`) | Web client |

CI (`.github/workflows/`) runs all of these, plus a container smoke test and the full reference deployment behind HTTPS.

## Deploying

[deploy/README.md](./deploy/README.md) covers the whole process: DNS, the Google OAuth client, secrets, Caddy (HTTPS/WSS), TLS-only PostgreSQL, health probes, log redaction, upgrades and rollback, and backup and restore. The client can stay on Vercel or be served from the same host.

## Documentation

| Topic | Document |
|---|---|
| Architecture, threat model, keys, protocol, API, delivery | [Docs/SYSTEM_DESIGN.md](./Docs/SYSTEM_DESIGN.md) |
| Capacity, thresholds and when to scale | [Docs/SCALABILITY_BASELINE.md](./Docs/SCALABILITY_BASELINE.md) |
| Forward secrecy evaluation (#5) | [Docs/17_Forward_Secrecy_Protocol_Evaluation.md](./Docs/17_Forward_Secrecy_Protocol_Evaluation.md) |
| Retiring the Supabase deployment (#41) | [Docs/LEGACY_SUPABASE_DECOMMISSION.md](./Docs/LEGACY_SUPABASE_DECOMMISSION.md) |
| Product goals and backlog | [Docs/README.md](./Docs/README.md) |

## Contributing and security reports

Read [CONTRIBUTING.md](./CONTRIBUTING.md). For changes to authentication, keys, the protocol or retention, state what is implemented, what the PR changes, and which negative tests cover it. Report vulnerabilities privately to the maintainers, never in a public issue, and don't include real user data or key material.

## License

[MIT](./LICENSE)
