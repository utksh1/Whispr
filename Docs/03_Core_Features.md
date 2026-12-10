# Whispr — Core Features

> **One existing product, incremental redesign.** This is the target feature backlog, **not** a claim that these capabilities are already shipped.

## Current application

* **API (implemented and tested):**
  * Google sign-in with revocable sessions.
  * Profiles and handle directory.
  * Device registration, pairing approval and revocation, with signed prekeys.
  * A pending-only ciphertext mailbox (idempotent sends, exact device fan-out, ACK deletion, 14-day expiry, receipts) and Socket.IO hints.
* **Client:** the browser client is being rebuilt on the new API (`client/src/lib/whispr`).
* **Removed:** the old Supabase app, the Express demo server and its admin route.

The P0 acceptance criteria below remain the yardstick. A row is complete only when the client side is also tested end to end.

## P0 — Core architecture and usable private messaging

| Feature | Acceptance requirement |
| --- | --- |
| Encrypted local message history | Messages persist in device-local encrypted database; no permanent server conversation archive |
| Per-device pending mailbox | Authenticated ciphertext fetch, idempotent send, durable ACK, configurable TTL, expiry cleanup |
| Offline reliability | Durable sender outbox; retry after restart; ACK only after recipient's local commit |
| Reviewed one-to-one E2EE | Authenticated session setup, forward-secret ratcheting, replay and out-of-order handling |
| Key verification | Safety numbers/QR verification, pinned identity, visible unexpected key-change warnings |
| Secure key/recovery management | No plaintext PKCS#8 in `localStorage`, separate login/backup secrets, no silent backup overwrite |
| Encrypted image and document transfer | Client encryption, authenticated manifest/chunks, private temporary object storage |
| Account and privacy settings | Device/security settings, retention disclosure, safe errors, recoverability warnings |
| Security hardening | Strong mandatory secrets, no admin surface, server-side account/device authorization, negative CI tests |

### P0 — Delivery and platform requirements

* **Delivery semantics:**
  * Nothing is reported as accepted before commit.
  * Retries are idempotent per `(message, device)`.
  * Recipients ACK only after their local commit.
  * Pending mail has a bounded TTL and expiry cleanup.
  * Hints are sent after commit and are never needed for correctness. *(API: done.)*
* **Abuse limits:** per-account and per-route rate limits, plus per-IP limits at the edge. Fan-out and envelope sizes are capped. *(Done.)*
* **Measured capacity:** a load baseline, plus alert thresholds for queue age, DB saturation and reconnect storms. *(Done for one host: [SCALABILITY_BASELINE.md](./SCALABILITY_BASELINE.md).)*
* **Self-hosted operation:**
  * No proprietary backend.
  * Direct OIDC.
  * PostgreSQL with separate migrator and runtime roles.
  * HTTPS/WSS reverse proxy.
  * Backup and restore drills.
  * CI security-negative tests.

  *(Done: [deploy/](../deploy/README.md).)*
* **Attachments (P1):** client-encrypted chunks in S3-compatible object storage behind a storage adapter. Text messaging never depends on it.

## P1 — Product completeness

Resumable video and voice-note attachments; local-only message search; message statuses (queued, accepted, delivered, optionally read); block/report controls; delete-for-me and best-effort remote delete requests; encrypted backup export/restore; multiple authorized devices with device-specific sessions and per-device delivery.

## P2 — Explicitly deferred

Group messaging (consider MLS), encrypted calling, social/discover feeds, rich reactions, large-scale server federation and anonymity features. Do not delay secure one-to-one chat to build these.

## UX guarantees and non-guarantees

- "Server accepted" is not "recipient delivered"; "delivered to device" is not "read by human".
- "Delete for everyone" is best effort; it cannot remove screenshots, exported copies or offline backups.
- Browser-local storage may be cleared/evicted. Users need recovery options and explicit warnings.
- The relay can know delivery metadata. Avoid claiming the service is metadata-blind.
- Encrypted file upload must not bypass client-side content validation and safe preview rules.

## Demo tooling policy

A ciphertext inspection/tampering demo may be preserved in a separate, non-production-only environment with explicit authorization and never with public privileged admin access. Demo-only controls must not be framed as production features.

See [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) and the roadmap issue [#34](https://github.com/utksh1/Whispr/issues/34).
