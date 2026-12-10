# Whispr — Problem Statement

## Problem

Typical messaging products may encrypt transport yet retain conversation data or server-managed decryption capability. Even ciphertext-only server archives increase retention, recovery and metadata obligations. Secure messaging must handle offline recipients, lost devices, attachments, identity substitution and failures without pretending the backend is universally trusted.

## Target outcome

Build the **existing Whispr application** into a local-first, end-to-end encrypted messaging product where:

- Only authorized endpoints process message and attachment plaintext.
- Long-term history belongs in locally protected storage, not a perpetual server message table.
- The server retains a short-lived, access-controlled encrypted mailbox for offline delivery, deleting per-device envelopes after durable ACK or expiration.
- Attachments are encrypted on-device, stored as time-limited ciphertext objects and decrypted on recipients' devices.
- Peer identity is authenticated/verified beyond trusting any server-supplied public key.
- Backup recovery uses a separately controlled secret and does not silently overwrite older encrypted key material.
- Crash/retry/replay behavior has explicit delivery semantics and testable guarantees.

## Main engineering challenges

Crash-safe ratchet and local DB state; asynchronous key exchange; malicious-directory detection; per-device fanout; queue authorization and RLS; offline timeout semantics; secure media chunking; multi-device recovery; migration of existing encrypted server history; endpoint/browser security.

## Measurable success

Demonstrate two independent devices exchanging E2EE messages while one is offline; verified local persistence; server queue empty after recipient's durable ACK; attachment ciphertext unreadable by object store; repeated/reordered delivery safe; identity substitution detected/warned; failure to decrypt backup never overwrites it; browser/DB breach limitations documented.

## Additional scalability success criteria (TARGET)

At agreed peak load, the system must preserve per-device mailbox delivery despite Redis notification loss, gateway restarts, duplicate request retries and recipient reconnects. It must apply quotas/backpressure rather than falsely accept undurable messages, retain only bounded pending ciphertext, and prevent a cached device key or CDN object from bypassing access rules. Client-local messages must be recoverable from explicitly configured encrypted backups when storage is lost.

The measured single-host baseline and the scaling thresholds are in [SCALABILITY_BASELINE.md](./SCALABILITY_BASELINE.md).

## Control and deployability requirement

Whispr runs on infrastructure its operator controls: a container host (or any OCI runtime), PostgreSQL and an HTTPS reverse proxy. It has no proprietary backend service. Google OIDC proves only that someone controls an account. It never makes a messaging device trusted: device keys are certified by the account identity key, and contacts pin that key. Whispr does not implement its own password or OAuth cryptography. See [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) §1–4.

## Non-goals

Immediate group chat, calls, federation, high-scale distributed microservices, guaranteed recipient deletion, anonymity from global observers, or protection from an actively compromised endpoint.

**Current state:** the API side of this target is implemented and tested (pending-only mailbox, per-device keys, ACK deletion), and the browser client is being rebuilt on it. See [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) and the roadmap issue [#34](https://github.com/utksh1/Whispr/issues/34).
