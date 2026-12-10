# Whispr system design (v2, self-hosted)

**Status:** canonical. This document replaces the Supabase-era architecture. Where an older file in `Docs/` disagrees with this one, this one wins. Each section says whether it describes **implemented** behavior or a **planned** extension.

## 1. Goals and non-goals

Whispr is a browser messenger in which:

1. **Only endpoints see plaintext.** The server stores, routes and deletes opaque, signed ciphertext envelopes.
2. **Devices own history.** Conversation history lives in an encrypted local database on each device. The server holds a message only until every addressed device acknowledges it or it expires.
3. **Identity is verifiable.** Signing in with Google proves control of a Google account, not ownership of a messaging key. Each account has an identity key whose fingerprint users can compare (safety numbers), and key changes are blocking events.
4. **The backend is ordinary infrastructure.** It is a Node.js container and a PostgreSQL database. There is no Supabase, Firebase, managed realtime service or mandatory cache, and any host that runs a container with long-lived HTTP connections works.

Not built yet: group chats, group calls, native apps, and multi-region deployment (see §13). Server-side message search stays out of scope, because the server never holds plaintext.

## 2. Components

```mermaid
flowchart LR
  subgraph Browser["Browser device (one IndexedDB origin = one device)"]
    UI["Next.js UI<br/>client/src/app"]
    CORE["Client core<br/>client/src/lib/whispr"]
    VAULT[("Encrypted vault (IndexedDB)<br/>keys · pins · history · outbox · dedup")]
    UI --> CORE <--> VAULT
  end

  subgraph Host["Container host"]
    API["Whispr API (Node 24)<br/>api/src"]
    WORK["Sweeper (same process,<br/>every replica, SKIP LOCKED)"]
  end
  PG[("PostgreSQL 16+<br/>authoritative state")]
  GOOGLE["Google OIDC"]

  CORE -- "HTTPS JSON + session cookie" --> API
  CORE <-. "Socket.IO: 'mailbox' hints only" .-> API
  API --> PG
  WORK --> PG
  PG -. "LISTEN/NOTIFY (committed enqueue)" .-> API
  API -- "authorization code + PKCE" --> GOOGLE
```

| Component | Responsibility | Holds |
| --- | --- | --- |
| **Web client** (`client/`) | UI, all cryptography, local history, outbox and retry, mailbox sync | Private keys, plaintext (in the encrypted vault) |
| **API** (`api/`) | Google sign-in, sessions, profiles/directory, device registry, key directory, mailbox, realtime hints, sweeping | Public keys, pending ciphertext, short-lived delivery ledger |
| **PostgreSQL** | The only source of truth for server state; NOTIFY fan-out between API replicas | See §6 |
| **Google** | Authenticates the human; returns a stable `(iss, sub)` | Nothing from Whispr |

The API is a **modular monolith**: one process with the modules `auth`, `profiles`, `devices`, `mailbox`, `realtime` and `sweeper`. Run more identical replicas behind a load balancer to scale out (§10). Nothing has to be split into microservices.

## 3. Trust boundaries and threat model

| Adversary | What they can do | What stops them |
| --- | --- | --- |
| Network attacker | Observe and alter traffic | TLS everywhere (`verify-full` to Postgres); E2EE payloads |
| Database thief or backup leak | Read every server table | Only ciphertext, public keys and SHA-256 hashes of session tokens are stored; no plaintext, private keys or Google tokens |
| Malicious or compromised API operator | Substitute keys, inject devices, drop or delay mail, read metadata | Keys are pinned (TOFU) and verifiable with safety numbers; device certificates must chain to the pinned identity key; envelopes are signed. **It can still** drop mail, suppress revocations, and see who messages whom and when. |
| Stolen Google account | Sign in as the victim | A new device must be **approved by an existing device** (pairing). The alternative "reset identity" path rotates the identity key, which every contact sees as a blocking key-change warning. |
| XSS or malicious extension | Run as the page | Out of scope for cryptography. Mitigated with a strict CSP and no third-party scripts; vault keys are non-extractable `CryptoKey`s, so they can be *used* but not *copied* by a passive dump. |
| Stolen unlocked device | Everything that device could do | The user revokes it from another device; revocation ends its sessions, deletes its pending mail and excludes it from future fan-out. |

Metadata the server necessarily sees: account IDs of sender and recipient, device IDs, timestamps, envelope sizes (padded to 256-byte buckets), and IP addresses at the edge.

## 4. Identity and key model

All keys are Web Crypto keys. Private keys are generated in the browser and stored only in the vault.

| Key | Algorithm | Scope | Purpose |
| --- | --- | --- | --- |
| **Account identity key (AIK)** | ECDSA P-256 | One per account; copied to paired devices | Certifies the account's devices; its fingerprint is the safety number |
| **Device signing key (DSK)** | ECDSA P-256 | One per device | Signs prekey bundles, envelopes, pairing transfers and session-binding proofs |
| **Prekey** | ECDH P-256 | One current per device, rotated | HPKE recipient key for incoming envelopes |

### 4.1 Signed statements

Every signature covers the **canonical encoding** of a statement object: UTF-8 JSON with keys sorted lexicographically at every level and no whitespace. Values are strings, safe integers or nested objects; floats, `null` and arrays are rejected. Every statement has a `t` (type) field, which gives domain separation. Signatures are ECDSA P-256/SHA-256 in IEEE P1363 (raw `r‖s`, 64 bytes), base64url-encoded. Client and server each implement the encoder, and both test suites check the shared vectors in `api/test/vectors/canonical.json`.

| Statement `t` | Signed by | Fields |
| --- | --- | --- |
| `whispr.device-cert.v1` | AIK | `account`, `device`, `signingKey` (SPKI), `issuedAt` |
| `whispr.prekey.v1` | DSK | `account`, `device`, `prekeyId`, `prekey` (raw point), `revision`, `expiresAt` |
| `whispr.device-proof.v1` | DSK | `account`, `device`, `challenge` (server nonce) |
| `whispr.envelope.v1` | DSK | `header` (below), `enc`, `ct` |
| `whispr.pairing.v1` | approver DSK | `account`, `device` (new), `approver`, `enc`, `ct` |

### 4.2 Device lifecycle

```mermaid
stateDiagram-v2
  [*] --> active: first device (account has no identity yet)
  [*] --> pending: pair (identity exists)
  [*] --> active: reset identity (revokes all others)
  [*] --> active: recover using the existing identity key
  pending --> active: approved by an active device
  pending --> revoked: rejected or expired (24 h)
  active --> revoked: revoked by any own active device
  revoked --> [*]
```

* **First device:** generates the AIK, DSK and prekey, self-certifies with the AIK, and becomes `active`. The server sets the profile's `identity_key`.
* **Pairing (preferred for additional devices):** the new device registers as `pending` with its DSK and prekey and shows a 16-digit **pairing code** derived from its DSK fingerprint. On an active device the user compares the code and approves. The approver signs a device certificate with the AIK and sends the AIK private key HPKE-sealed to the new device's prekey inside a signed `whispr.pairing.v1` transfer. The new device verifies that the transfer decrypts to the AIK matching the account's published identity key. By default the approver then copies its message history to the new device (§8.2).
* **Reset identity (lost every device):** the account owner, authenticated only by Google, can create a new AIK. The server revokes every other device and increments `identity_version`. Contacts see a blocking "identity changed" warning. This is deliberate: account sign-in alone must never be able to silently impersonate a verified identity.
* **Recovery:** a signed-in user can enroll a new device by presenting a certificate under the existing identity key. The encrypted recovery file and its separately saved random key recover that signing key. Recovery leaves the identity version and existing devices in place.
* **Revocation:** an active device revokes any device on its own account, including itself. The server marks it `revoked`, revokes every session bound to it, deletes its pending envelopes (their deliveries become `expired`), disconnects its sockets on every replica (via NOTIFY), and removes it from key-directory responses.
* **Session binding:** a Google session starts without a device. The client proves possession of its DSK by signing a server challenge (`whispr.device-proof.v1`). The session is then bound to that device, and every mailbox and messaging call acts as that device. Several tabs of one browser profile share the session and the device.

### 4.3 Verification policy (issue #4)

The client keeps a **pin** per contact account: `{identityKey, identityVersion, verified, firstSeen}`.

1. **First contact:** pin the identity key (TOFU). The contact shows as *unverified* until the user compares the safety number.
2. **Every key fetch:** each device certificate must verify under the **pinned** AIK, and each prekey bundle must verify under that device's DSK, carry the right `account`/`device`, be unexpired, and have a revision no lower than the highest one seen locally. Failing devices are excluded, and a contact with zero valid devices cannot receive mail.
3. **Identity key changed:** the pin enters `changed`, and sending is **blocked** until the user explicitly accepts the new key, which resets `verified` to false.
4. **Safety number:** 60 digits from SHA-256 over the canonical encoding of both `(accountId, identityKey)` pairs sorted by account ID. Both sides compute the same number.

The server cannot add a device to a pinned account without an AIK signature. It can still withhold a revocation, which is a documented limitation.

## 5. Message encryption (issue #5, partial)

Each recipient device gets its own envelope, sealed with **HPKE (RFC 9180) base mode: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM** using the maintained `@hpke/core` library, which is tested against the RFC vectors. Whispr implements no cipher, KDF or ratchet of its own.

```
header = { t:'whispr.envelope.v1', v:1, message, sentAt,
           senderAccount, senderDevice, recipientAccount, recipientDevice,
           peerAccount, prekeyId }
info   = canonical({ t:'whispr.hpke-info.v1', recipientDevice, prekeyId })
aad    = canonical(header)
(enc, ct) = HPKE.Seal(recipientPrekey, info, aad, pad256(canonical(payload)))
sig    = DSK_sender.sign(canonical({ t:'whispr.envelope.v1', header, enc, ct }))
```

`peerAccount` is the other party in the conversation. Envelopes to the sender's own devices (self-sync) have `recipientAccount = senderAccount` and `peerAccount = recipient`. The receiver checks, in order:

1. The header names this device.
2. The sender device's certificate verifies under the pinned sender AIK.
3. The signature verifies under that DSK.
4. The prekey ID is one it holds.
5. HPKE opens.
6. `message` has not been seen before (dedup store).

**Security properties, stated precisely:**

* **Sender authentication:** yes, via the DSK signature chained to a pinned AIK.
* **Forward secrecy:** coarse-grained. Every envelope uses a fresh ephemeral HPKE key. Prekeys rotate every **7 days**, and a superseded prekey's private key is deleted **21 days** after rotation (14-day mailbox TTL plus 7 days of slack). Compromising a device later than that cannot decrypt envelopes captured earlier. Compromising a long-term AIK or DSK alone never decrypts anything, because they only sign.
* **Post-compromise security:** limited to the rotation boundary. An attacker who copied a device's state reads mail sealed to prekeys they copied; after the next rotation they need an active attack, such as key substitution, which pinning surfaces.
* **Not provided:** per-message ratcheting (Double Ratchet) and deniability. Issue #5 remains open until a maintained, browser-supported, independently reviewed ratchet is available and integrated. This construction is an interim step that is far stronger than the previous static ECDH scheme, and it is not a substitute for that review.

Plaintext payload: `{ v:1, kind:'text', body, sentAt }`. The body is limited to 8 KiB, and the padded payload to 16 KiB.

## 6. Data model (PostgreSQL)

Schema `whispr_app`, owned by `whispr_migrator`. The API connects as `whispr_runtime`, which has only the DML grants listed in each migration. Migrations are numbered, transactional and checksummed (`api/migrations`).

```mermaid
erDiagram
  accounts ||--o| profiles : has
  accounts ||--o{ sessions : has
  accounts ||--o{ devices : owns
  devices ||--o{ sessions : "bound to"
  devices ||--o| device_pairings : "pending transfer"
  devices ||--o{ deliveries : "recipient / sender"
  deliveries ||--o| pending_envelopes : "ciphertext while pending"
  devices ||--o| push_subscriptions : "wake-up endpoint"
  devices ||--o{ history_parts : "history copy in transit"
  accounts ||--o{ media_objects : "uploaded media"
  devices ||--o{ call_signals : "call setup in transit"
```

| Table | Purpose | Retention |
| --- | --- | --- |
| `accounts` | `(issuer, subject)` mapped to a stable UUID; never matched by email | Account lifetime |
| `auth_flows` | OIDC `state`/`nonce`/PKCE verifier, keyed by a hashed cookie token | 10 minutes, single use |
| `sessions` | SHA-256 of the session token, account, bound device, expiry, revocation | 7 days |
| `profiles` | Handle (`^[a-z0-9][a-z0-9_-]{2,31}$`), display name, identity key, identity version | Account lifetime |
| `devices` | Status, DSK, AIK certificate, current signed prekey and revision | Revoked rows kept for audit |
| `device_pairings` | One sealed pairing transfer for a pending device | Until confirmed, or 1 hour |
| `deliveries` | `(message_id, recipient_device)` idempotency key, sender device, `pending/delivered/expired` | Pending until ACK or 14 days; terminal rows 7 days |
| `pending_envelopes` | Signed ciphertext for one recipient device | Deleted at ACK, expiry or revocation |
| `history_parts` | Signed, HPKE-sealed parts of a history copy from one own device to another | Until the target merges it, revocation, or 7 days |
| `media_objects` | ID, uploader, ciphertext size and expiry of each encrypted file in object storage (no names, types or keys) | 14 days; abandoned uploads 1 hour |
| `call_signals` | Sealed, signed WebRTC offers, answers and hang-ups for one device | Until acknowledged; at most 2 minutes |
| `push_subscriptions` | One browser push endpoint URL per device (no keys, no content) | Until alerts are turned off, sign-out, revocation or the push service reports it gone |

There is **no** server table of conversations or messages. One-to-one membership is the pair named in a send request. Group chat (planned) will add an explicit membership table.

## 7. API

All bodies are JSON (request bodies are capped at 256 KiB) and every response sets `Cache-Control: no-store`. Authentication is the HttpOnly session cookie (`__Host-whispr_session` under HTTPS). Every state-changing request must carry `Origin` equal to `WHISPR_WEB_ORIGIN` **and** `X-Whispr-CSRF: 1`, which forces a CORS preflight. Errors use `{ "error": "<code>" }` with conventional status codes.

| Method and path | Caller | Purpose |
| --- | --- | --- |
| `GET /auth/google` · `GET /auth/google/callback` · `GET /auth/session` · `POST /auth/logout` | Browser | OIDC sign-in and sign-out (PKCE, state, nonce) |
| `GET /v1/me` | Signed in | Account, profile, bound device |
| `PUT /v1/me/profile` | Signed in | Claim or rename handle, set display name |
| `POST /v1/devices/challenge` | Signed in | Fresh 32-byte nonce for a device proof |
| `POST /v1/devices` | Signed in, no device | Register (`first`, `pair`, `reset` or `recover`) and bind |
| `POST /v1/devices/bind` | Signed in | Bind the session to an existing device (proof) |
| `GET /v1/devices` | Bound device | List own devices |
| `POST /v1/devices/:id/approve` | Active device | Certify a pending device and store its pairing transfer |
| `GET` / `DELETE /v1/devices/self/pairing` | Pending device | Fetch, then confirm, its transfer |
| `POST /v1/devices/:id/revoke` | Active device | Revoke an own device |
| `PUT /v1/devices/self/prekey` | Active device | Rotate the signed prekey (revision must increase) |
| `GET /v1/directory?q=` | Active device | Handle prefix search (at most 20 results) |
| `GET /v1/accounts/:id/keys` | Active device | Identity key and the active devices' certificates and prekeys |
| `POST /v1/messages` | Active device | Atomically enqueue one envelope per addressed device |
| `GET /v1/mailbox?after=&limit=` | Active device | Oldest pending envelopes for this device |
| `POST /v1/mailbox/ack` | Active device | Acknowledge after local commit; deletes ciphertext |
| `POST /v1/deliveries/query` | Active device | Delivery state of the sender's own messages |
| `POST /v1/devices/:id/history` | Active device | Upload one sealed part of a history copy for another own active device (§8.2) |
| `GET /v1/devices/self/history` · `GET` / `DELETE /v1/devices/self/history/:transfer` | Active device | List, fetch and delete history copies addressed to this device |
| `GET /v1/media` | Signed in | Whether media is on, and the size limit |
| `POST /v1/media` · `POST /v1/media/:id/complete` | Active device | Reserve an object and get a presigned upload URL for exactly that many bytes; confirm the upload (§8.3) |
| `GET /v1/media/:id` | Active device | A 5-minute presigned download URL for a completed object |
| `GET /v1/calls/ice` | Active device | STUN/TURN servers for a call, with a TURN credential that expires (§8.4) |
| `POST /v1/calls/signals` | Active device | Relay sealed call signals to the peer's or this account's devices |
| `POST /v1/calls/signals/fetch` · `POST /v1/calls/signals/ack` | Active device | This device's waiting signals; acknowledge (delete) them up to a sequence number |
| `GET /v1/push` | Signed in | Whether background alerts are on, and the server's VAPID public key |
| `PUT` / `DELETE /v1/devices/self/push` | Active / bound device | Register or remove this device's push endpoint (§8.1) |
| `GET /livez`, `GET /readyz` | Orchestrator | Liveness; readiness (database, grants, migration checksums) |

**Realtime:** Socket.IO at `/socket.io`. The handshake must present the session cookie of an active device and an allowed `Origin`. The server emits only `mailbox` (no payload) and `revoked`. Clients never trust an event for content; they treat it as a hint to fetch.

## 8. Delivery protocol

```mermaid
sequenceDiagram
  participant A as Sender device
  participant API
  participant DB as PostgreSQL
  participant B as Recipient device
  A->>A: encrypt per device, store in outbox (state local_queued)
  A->>API: POST /v1/messages {messageId, recipientAccountId, envelopes[]}
  API->>DB: BEGIN; check exact active device set; INSERT deliveries + pending_envelopes ON CONFLICT DO NOTHING; pg_notify(device); COMMIT
  API-->>A: 202 accepted (outbox state accepted)
  DB-->>API: NOTIFY (only after commit, every replica)
  API-->>B: socket 'mailbox'
  B->>API: GET /v1/mailbox
  B->>B: verify, decrypt, commit message + dedup marker locally
  B->>API: POST /v1/mailbox/ack {messageIds}
  API->>DB: delete ciphertext, mark delivered, notify sender devices
  A->>API: POST /v1/deliveries/query → delivered
```

* **Exact fan-out:** the envelope set must address exactly the recipient account's active devices plus the sender's other active devices. Otherwise the API answers `409 device_list_stale` with the current device IDs, and the client refetches keys, verifies them and re-encrypts. A revoked device is never addressed, and a newly paired device always is.
* **Idempotency:** the client picks `messageId` (UUIDv4) once and stores it in the outbox. Retries insert `ON CONFLICT DO NOTHING`. A conflicting row from a different sender device is rejected.
* **At-least-once with dedup:** the recipient ACKs only after its vault transaction commits. A crash before commit leads to redelivery. A crash after commit but before ACK also leads to redelivery, which the dedup store drops, followed by an ACK.
* **Missed notifications are harmless:** the client sweeps the mailbox on start, on every socket (re)connect, after every hint and every 60 seconds. A sweep always starts from the oldest pending row, because acknowledged rows are deleted, so a late-committing row cannot be skipped permanently.
* **Expiry:** after 14 days an undelivered envelope is deleted and its delivery becomes `expired`. The sender shows *not delivered*, never *delivered*.
* **Delivery states (sender UI):** `local_queued`, then `accepted`, then `delivered` (any recipient-account device acknowledged), or `expired` / `failed`.

### 8.1 Background push (Web Push)

Socket hints reach only open tabs. To alert a user whose browser has Whispr closed, the API sends an **empty** Web Push message (RFC 8030, VAPID per RFC 8292). Push is optional and is on only when `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY` are set.

* **Subscribing:** when the user turns on alerts, the browser registers `public/sw.js`, subscribes with the server's VAPID public key and sends only the endpoint URL (`PUT /v1/devices/self/push`). The payload-encryption keys are never sent, because there is no payload. Each visit re-sends the endpoint, which repairs rotated subscriptions. Turning alerts off, signing out or revoking the device deletes the subscription.
* **When a push is sent:** `POST /v1/messages` sets `deliveries.push_at = now() + 8 s` for the peer's devices, but never for the sender's own devices. ACK, expiry and revocation clear it. A dispatcher on every replica claims due rows with `FOR UPDATE SKIP LOCKED` every 4 seconds and pushes each affected device once. A device that is online acknowledges within the delay, so it is never pushed, and several unread messages produce a single push.
* **What leaves the server:** a POST with no body to the browser vendor's push service (Google, Mozilla, Apple or Microsoft). The service learns only that this subscription got a wake-up at that time. The service worker shows a generic “You have new messages” alert. Sender names appear only in alerts raised by an open tab, and message text never appears in any alert.
* **SSRF guard:** endpoints must be `https` on a known push service host, with no port or credentials, and the dispatcher does not follow redirects.
* **Delivery:** pushes are best effort and at most once per delivery. A failed push only delays the alert, because the mailbox still holds the message. A `403`, `404` or `410` answer deletes the subscription.

### 8.2 History copy between own devices

The mailbox carries only messages sent after a device joins. To give a newly paired device the conversations from before, an existing device copies its local history to it. The copy goes from device to device, encrypted, and the server relays only ciphertext.

* **When:** approving a pending device copies history by default (the user can untick it). **Security → Copy history to …** sends a fresh copy to any other active device later.
* **What:** messages, contacts (with their pinned identity keys and verification), read markers, deletion tombstones and imported archives. Each record is rebuilt from whitelisted fields on export and again on import. Outgoing messages arrive as sent, delivered or expired, never as queued, so the new device never re-sends them. Ones the sender had not sent yet show as "Waiting to send on another device" or "Not sent from another device", until that device's own self-sync envelope for the same message confirms them. The snapshot carries its export time.
* **How:**
  1. The sender gzips the snapshot (`CompressionStream`) and splits it into 128 KiB parts.
  2. It seals each part with HPKE to the target's current signed prekey, after verifying the target's certificate under the account identity key.
  3. It signs `{header, enc, ct}` with its device key. The header (`whispr.history.v1`) names the account, the target, the sender, the transfer, the index and count, and the prekey. It is authenticated as AEAD data.
* **Server:**
  * Accepts parts only from an active device, only for another active device of the same account.
  * Holds at most 256 parts per transfer and three open transfers per target. A new transfer from a sender replaces that sender's earlier ones to the same target, so an abandoned copy never blocks the next one. A target that is still busy gets `429 history_target_busy`, which the sender reports instead of retrying.
  * Drops incomplete transfers after 24 hours without a new part.
  * Is idempotent on `(target, transfer, index)`.
  * Sends the target a hint once a transfer is complete. The first mailbox page then carries `history: true`, so idle devices make no extra request.
  * Deletes parts when the target discards them, after 7 days, or when either device is revoked.
* **Target:**
  1. Merges only a complete transfer.
  2. Verifies the sender's certificate under the pinned account identity key, and verifies each signature, index and count.
  3. Decompresses the transfer, refusing more than 64 MiB (the sender refuses to export more). It refuses a snapshot exported more than 8 days ago or dated in the future, and a transfer ID it has merged before. Old snapshots therefore cannot be replayed to bring back messages whose tombstones (kept 21 days) have expired.
  4. Imports a contact it does not know only if the contact's identity key and version still match the live directory, so a copied pin can neither lock a contact out nor vouch for a retired key.
  5. Merges without overwriting: existing messages and contacts win, tombstoned messages stay deleted, and read markers only move forward. A contact pinned to a different identity key on the target is left alone. Copied messages raise no new-message alert.
  6. Deletes the transfer from the server. A transfer that fails verification is discarded. Network or storage errors leave it for the next sync. A history failure never blocks the mailbox sweep or the outbox.
* **Trust:** history is accepted only from devices certified by the account identity key, so it carries that device's word for past messages, including incoming ones it could have invented. This is the same trust an account already places in its own devices, which can read and send everything.

### 8.3 Encrypted media

Photos, videos and files up to 25 MiB travel as ciphertext through S3-compatible object storage: a self-hosted SeaweedFS in the reference deployment, or a hosted store such as Cloudflare R2, Backblaze B2 or AWS S3. Media is optional and is on only when the `MEDIA_S3_*` settings are present.

* **Sending:**
  1. Still images the browser can decode (JPEG, PNG, WebP, AVIF, BMP) are scaled to at most 2048 px on the long edge and re-encoded, as WebP where the browser can. Re-encoding also strips EXIF and location data. A 32 px preview travels inside the message. Other files, and GIFs (to keep animation), are sent unchanged. Videos and photos that cannot be re-encoded (HEIC, TIFF, or a decode failure) may still carry where and when they were taken, so the sender is asked before they leave the browser.
  2. The API reserves an object for the exact ciphertext size and returns a 15-minute presigned `PUT` URL that signs that `content-length` and `Content-Type: application/octet-stream`, so nothing stored can be served back as a page. Each account may reserve 500 objects or 1 GiB per 24 hours; reservations from one account are serialized, so concurrent requests cannot overshoot.
  3. The browser encrypts the file with a fresh AES-256-GCM key (the object ID is bound as associated data), uploads straight to the store, and asks the API to confirm the stored size.
  4. The message's end-to-end encrypted payload (`kind: "media"`) carries the object ID, the key, the type, a cleaned file name, the size and the preview. The server never sees the key, name or type.
* **Receiving:** images up to 5 MiB load when shown; larger images and other files load when asked, at most three at a time. The API gives any active device a 5-minute presigned `GET` URL for a completed object; the ID inside the encrypted message is the capability. The browser checks the size before reading the body, decrypts, and keeps the plaintext in its encrypted vault, so later views and the sender's own copy need no download. The vault keeps up to 1 GiB of media and drops the oldest files beyond that; a full disk never blocks messaging.
* **Display:** only known image, video and audio types are shown inline. Everything else, including SVG and HTML, is only ever saved as a download of opaque bytes. File names lose paths, control characters and bidirectional overrides, and inline types are saved with the extension of their real type.
* **Retention:** the sweeper deletes objects 14 days after the upload completes (the mailbox TTL) and abandoned reservations after an hour. An object the store refuses to delete is retried later without holding back the rest. A device that never opened a file within 14 days cannot fetch it afterwards. History copies (§8.2) carry media messages, not the files.
* **Storage access:** the API signs URLs (AWS Signature Version 4) and reaches the store only to check sizes and delete. Media bytes never pass through the API. `npm run media:setup` creates the bucket and allows browser requests (CORS) only from the web origin. Presigned URL signatures are removed from Caddy's access and error logs.
* **Self-hosted store:** SeaweedFS refuses to start without real keys, keeps its master, volume and filer on loopback, and sits on an internal network shared only with the API and Caddy. Only the signature-checking S3 gateway is reachable. Caddy serves every object as an `application/octet-stream` attachment under a sandbox CSP and hides the store's status pages.

### 8.4 Voice and video calls

One-to-one calls use WebRTC. Audio and video are encrypted end to end by DTLS-SRTP between the two browsers; the server never carries media, only (optionally) a TURN relay forwards the encrypted packets.

* **Signalling:** the offer and answer carry the DTLS fingerprints that key the media encryption, so they must not be swappable. Each signal (`offer`, `answer`, `decline`, `busy`, `cancel`, `hangup`, `handled`) is HPKE-sealed to one device's prekey and signed by the sender's device key, like a message, under its own header type (`whispr.signal.v1`), so a signal can never be taken for a message or the other way round. Receivers verify the sender's device certificate under the pinned identity, refuse signals more than 90 seconds old or ahead, and accept an answer or hang-up only from the device that took part. The API relays signals through `call_signals` and a socket `signal` hint. A device fetches its signals and then acknowledges what it processed, so a network error mid-batch loses nothing; anything older than 2 minutes is never handed out and is swept. One account may send another at most 30 signals a minute, and a device with 50 signals waiting accepts no more.
* **Ringing:** an offer goes to every device of the peer. The first device to answer wins; the caller cancels the others, and the answering device tells its own account's other devices the call was handled, so they stop ringing. Calls ring for 45 seconds from when the offer was sent. A second call while one is in progress gets `busy` (at most one automatic reply per caller every 30 seconds). Before an answer, only devices the call rang can decline or report busy; afterwards only the answering device can hang up.
* **Answering:** the ring prompt shows the caller's handle and whether you have verified them, or a warning when you have never exchanged messages (display names are not unique). Its buttons ignore input for 0.7 seconds after it appears, and a video call can be answered with audio only.
* **Teardown:** every setup step re-checks that its call is still live. If the user hangs up while the browser is still asking for the microphone or camera, or while an offer or answer is in flight, the tracks are stopped, the connection is closed and the other side is told; a call never connects without its UI.
* **Connectivity:** ICE candidates are gathered before an offer or answer is sent (no trickle), so setup takes one message each way. The callee gathers candidates (and so reveals its addresses) only after accepting. Without STUN/TURN only direct connections work, which is enough on one network but fails between many home and mobile networks. `GET /v1/calls/ice` returns the configured STUN servers and a TURN credential valid for an hour (coturn's shared-secret scheme): the relay stores no user passwords. The credential's user is an HMAC tag of the account, so the relay's per-user quota limits each account without learning which one it is.
* **Relay:** the reference deployment's coturn (`--profile calls`) refuses to relay to private, loopback, link-local and other special-purpose addresses, relays UDP only, limits allocations per account and in total and bandwidth per session, and does not start without its secret.
* **Where it rings:** calls ring on the Messages page while it is open, including in a background tab (with an alert when alerts are on). One tab per browser handles calls (a Web Lock picks it), so tabs never take each other's signals. Push does not wake a closed browser for a call.

## 9. Client architecture

`client/src/lib/whispr/`:

| Module | Responsibility |
| --- | --- |
| `encoding.js` | base64url, canonical JSON, padding |
| `keys.js` | Key generation, import/export, sign/verify, fingerprints, safety numbers, pairing codes |
| `envelope.js` | HPKE seal/open plus envelope signing and verification |
| `vault.js` | IndexedDB stores encrypted with a non-extractable AES-GCM key. Each logical write is one IDB transaction, with ciphertext prepared before the transaction opens. |
| `api.js` | Fetch wrapper (credentials, CSRF header, typed errors) |
| `device.js` | Register, pair, approve, reset, bind, prekey rotation and old-prekey deletion |
| `contacts.js` | Key fetch, verification against pins, key-change state |
| `messenger.js` | Send (outbox, fan-out, 409 retry), mailbox sweep, ACK after commit, receipts |
| `realtime.js` | Socket.IO hints, reconnect sweep |

**One writer per device:** browser tabs serialize account vault writes and mailbox sweeps with the Web Locks API (`whispr-account-<id>`). Each open Messages view refreshes after a sweep.

**Content Security Policy:** `default-src 'self'`, `connect-src` limited to the API origin, no inline scripts beyond what Next.js requires, and `frame-ancestors 'none'`.

## 10. Deployment and scaling

**Reference deployment** ([`deploy/`](../deploy/README.md)): on any container host, Caddy provides automatic HTTPS, WebSockets and per-IP rate limits in front of:

* the API image,
* a one-shot migrator,
* PostgreSQL, which accepts only TLS + SCRAM logins from the two application roles.

The web app and the API live on **split hosts**, for example `app.example.com` and `api.example.com`. The web app is either on Vercel or served by the same Caddy (`--profile web`). Both names **must be same-site** (the same registrable domain), so that the `SameSite=Lax` session cookie is sent with credentialed requests.

**Scale-out path (issue #37):**

1. One API instance and one Postgres are the baseline. Run `api/load/` to measure.
2. Add replicas behind a load balancer. Socket.IO uses WebSocket-only transport, so no sticky sessions are needed. Each replica `LISTEN`s, so NOTIFY reaches every replica and no Redis is needed. Every replica runs the sweeper; bounded batches with `FOR UPDATE SKIP LOCKED` keep them from colliding.
3. Scale Postgres vertically, then add PgBouncer in transaction mode. LISTEN uses one dedicated direct connection per replica.
4. Revisit (for example with Redis pub/sub or partitioning `pending_envelopes` by recipient hash) only when the thresholds in `Docs/SCALABILITY_BASELINE.md` are exceeded.

## 11. Operations

* **Health:** `/livez` (process alive) and `/readyz` (database reachable, runtime grants present, migration checksums match the image).
* **Logs:** structured, one line per request (method, route template, status, duration). Never log bodies, cookies, tokens, envelope contents or Google claims beyond the subject hash.
* **Secrets:** Google client secret and database passwords come from the host's secret store and are never in `NEXT_PUBLIC_*`.
* **Backups:** daily `pg_dump`, plus WAL archiving where the host supports it, with a tested restore (`deploy/README.md`). Losing the database loses only pending mail and account/device registrations, never history, which lives on the devices.
* **Rollback:** container images are immutable and pinned by digest. Migrations are forward-only, and readiness requires the database's migration history to match the image exactly. Redeploying the previous image therefore works only for releases that added no migration; otherwise, restore the pre-upgrade backup (`deploy/README.md` §6).

## 12. What was removed and why

| Removed | Reason |
| --- | --- |
| Supabase Auth, PostgREST, RLS and Realtime | Replaced by the Whispr API, standard PostgreSQL roles and Socket.IO hints. Removes vendor lock-in and the hardcoded project fallback. |
| Express/Socket.IO demo server (`server/`) | It was a second, incompatible backend with its own JWT auth. A single backend is easier to secure. |
| Password sign-up, and key backup encrypted with the login password | Google is the only identity provider. A backup tied to a login secret breaks when auth changes; device pairing replaces it. Identity recovery uses a separate randomly generated recovery key. |
| Server-side message history | Contradicted local-first ownership; the server now holds only pending ciphertext. |
| Static ECDH (`p256-hkdf-aes-gcm-v2`) | No forward secrecy and no key authentication. Replaced by HPKE to rotating signed prekeys with signed envelopes. |

**Data migration:** a user can import a static archive from the previous deployment into encrypted browser storage. Encrypted exports require the relevant historical public keys and the old password-encrypted private key backup. Imported history stays read-only and separate from live contacts. Legacy accounts and their keys do not become new Whispr identities.

## 13. Planned extensions (not implemented)

* Backup and restore of conversation history. Identity recovery files cover the account identity key.
* Group conversations (membership table plus a reviewed group protocol such as MLS).
* A reviewed Double Ratchet once a maintained browser implementation exists (#5).
