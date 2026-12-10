# Whispr — Project Overview

**Project:** Whispr (existing application; no separate versioned rewrite)

**Purpose:** Build a privacy-focused, end-to-end encrypted, **local-first** one-to-one messenger with secure offline delivery and encrypted attachments.

## Product model

Permanent conversation history lives on each authorized user's device in protected local storage. The service authenticates accounts, distributes public device-key material, relays **temporary encrypted message envelopes**, stores temporary encrypted attachment blobs, and emits realtime wake-up notifications. It is **not** the permanent source of message history.

A receiver who is offline needs server-held encrypted envelopes until durable delivery or expiry. A user losing every device and backup may lose history permanently; recovery is an explicit product feature, not an assumed server ability.

## Why this matters

TLS alone does not protect plaintext from a backend that processes it. E2EE moves message processing to the endpoints. Whispr additionally minimizes durable server content retention while preserving practical offline messaging, media transfer and recoverability.

## Target audience

People who value private communication, developers reviewing secure messaging designs, and security engineers evaluating realistic client, key-management and relay threat models.

## Explicit security limits

The relay still sees routing, timing, IP and payload-size metadata. A compromised key directory can attempt identity substitution unless clients verify keys. A hostile web app delivery origin or compromised endpoint can compromise plaintext despite E2EE. Whispr must not claim unconditional secrecy under all forms of server compromise.

## Architecture

Whispr is self-hosted and has no Supabase dependency. A single Node.js API, a modular monolith, runs in front of PostgreSQL. It signs users in directly with Google OIDC, keeps a registry of signed device keys, and relays per-device HPKE envelopes through a pending-only mailbox. Socket.IO carries wake-up hints only. Conversation history and private keys stay on devices. The full design is in [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md), and operations are covered in [deploy/README.md](../deploy/README.md).

## Status

* **Implemented and tested:**
  * The API, which covers accounts, profiles and directory, devices (first, pairing, reset and revocation), signed prekeys, the mailbox with exact device fan-out, idempotency, ACK deletion, expiry and receipts, and realtime hints.
  * The shared protocol modules.
  * Integration tests against real PostgreSQL.
  * A load baseline ([SCALABILITY_BASELINE.md](./SCALABILITY_BASELINE.md)).
  * CI and a reference deployment.
* **In progress:** the browser client on the new API (`client/`).
* **Not yet claimed:**
  * A ratcheting protocol with per-message forward secrecy ([17](./17_Forward_Secrecy_Protocol_Evaluation.md)).
  * An independent security review.
  * Attachments, groups and native apps.

Whispr is **not production-ready** until the client, an external review and a staging deployment are complete.
