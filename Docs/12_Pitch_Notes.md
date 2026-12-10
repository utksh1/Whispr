# Whispr — Pitch Notes

> Presentation narrative, **not** implementation or security certification. Whispr is being redesigned **in the existing project**; there is no separate 2.0 release.

## Elevator pitch

Whispr is an end-to-end encrypted messaging project built to minimize the amount of conversation content the backend can retain. The current prototype encrypts client-side; the target product will keep long-term chat history on devices and use server storage only for temporary encrypted delivery and encrypted attachments.

## Problem

Transport encryption does not by itself prevent server operators or attackers from seeing application plaintext. A centralized archive also increases retention and metadata exposure. Private messaging needs secure identity verification, key handling, offline delivery and recoverability.

## Current proof of concept

Whispr runs a self-hosted API on PostgreSQL. It covers Google sign-in, signed per-device keys and a pending-only mailbox of HPKE-encrypted envelopes that the server deletes after the recipient device acknowledges them. Integration tests and a load baseline cover the API, and the browser client is being rebuilt on it. Whispr **does not yet claim** per-message forward secrecy (a ratchet) or an independent security review.

## Platform ownership

Whispr is self-hosted: one Node.js API, PostgreSQL and an HTTPS proxy, which can run on any container host. There is no proprietary backend. Self-hosting adds control **and operational obligations**. It does not protect against malicious JavaScript or compromised endpoints.

## Target differentiation (NOT shipped)

- Device-owned encrypted chat history and local-only search.
- Temporary per-device encrypted mailboxes that delete after durable ACK or expiry.
- Audited/reviewed ratcheting one-to-one encryption, user-visible key verification and per-device management.
- Client-encrypted file/image/video transfer with short-lived ciphertext storage.
- User-controlled recovery independent of login credentials.
- Explicit privacy limits for server metadata, hostile web-origin scripts and compromised devices.

## Scalability story (TARGET; not an observed benchmark)

Whispr is designed so chat history remains local while an authoritative pending ciphertext mailbox supports offline devices. Stateless realtime gateways can be scaled independently; Redis may improve ephemeral presence/routing and permitted metadata reads but cannot become the message source of truth. File bytes move as client-encrypted chunks through private object storage rather than overloading the messaging API. A single modular backend is deliberately preferred before distributed infrastructure.

Do not advertise throughput, latency, global availability, Redis, CDN or multi-region capability as **implemented or measured** until deployment and tests support the claim. The measured baseline is [SCALABILITY_BASELINE.md](./SCALABILITY_BASELINE.md).

## Hosting story

The client runs on Vercel or any Next.js host. The API, PostgreSQL and Caddy run on one container host with automatic HTTPS ([deploy/](../deploy/README.md)). Text messaging needs no object storage, and Redis is not needed at the measured scale. The hosts relay ciphertext and never decrypt chat content. Nothing is deployed publicly yet.

## A grounded closing line

"Whispr is moving from encrypted chat as a feature toward a local-first secure-messaging architecture where the server delivers encrypted data but is not the permanent home of conversations."

## Demo guidance

Describe **existing** behavior separately from the **target** and never equate "ciphertext visible in admin" with proof against all server compromise. The threat model and protocol still require implementation and review.

Related: [Core Features](./03_Core_Features.md), [System design and threat model](./SYSTEM_DESIGN.md).
