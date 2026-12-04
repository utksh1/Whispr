# Whispr Documentation

These are the **existing project's canonical design docs**, updated in place to guide the local-first redesign. **There is no separate "2.0" version or docs directory.** Changes are incremental and must preserve safe migration of existing user data.

## Status language

- **Current / as-is:** behavior verified in the repository today.
- **Target / proposed:** design decision or planned work; **not implemented**.
- **Release gate:** validation required before declaring that capability production-ready.

At present, `/app` is the single production path using Supabase Auth, PostgreSQL/PostgREST with RLS and Supabase Realtime; `/demo` is a separate local-only Express/Socket.IO harness that is disabled in production. The future self-hosted OIDC/API/mailbox architecture remains a target, not deployed behavior. The product target is encrypted local conversation history, temporary per-device pending delivery, reviewed session cryptography, authenticated identity verification and client-encrypted attachments.

## Document index

| Document | Purpose |
| --- | --- |
| [01 — Project Overview](./01_Project_Overview.md) | Product vision, accurate limits and transition |
| [02 — Problem Statement](./02_Problem_Statement.md) | Security/privacy outcomes and success criteria |
| [03 — Core Features](./03_Core_Features.md) | P0/P1/P2 feature backlog, user promises and non-guarantees |
| [04 — System Architecture](./04_System_Architecture.md) | Trust boundaries, local-first data flow, mailbox/media responsibilities |
| [05 — Cryptography](./05_Cryptography_Security_Flow.md) | Current crypto vs reviewed protocol target, identity and backup lifecycle |
| [06 — Threat Model](./06_Threat_Model.md) | Assets, attackers, browser/server limitations and release gates |
| [07 — Tech Stack](./07_Tech_Stack.md) | Retained components vs prospective replacements |
| [08 — Database Design](./08_Database_Design.md) | Current schema drift, server pending mailbox and local encrypted data |
| [09 — API Design](./09_API_Design.md) | Existing APIs and explicitly proposed versioned mailbox/media contracts |
| [10 — Development Roadmap](./10_Development_Roadmap.md) | Ordered PR work and validation gates |
| [Legacy Supabase Setup and Exit](./10_Supabase_Setup.md) | Historical auth/config, tracked SQL, user recovery and decommissioning |
| [11 — Demo Flow](./11_Demo_Flow.md) | Isolated demo and honest security demonstration |
| [12 — Pitch Notes](./12_Pitch_Notes.md) | Claims grounded in current and intended capabilities |
| [13 — Scalability and Caching](./13_Scalability_and_Caching.md) | Cache hierarchy, Redis, gateway and mailbox scale, CDN security, TTL, SLO and failure matrix |
| [14 — Optimized Database Design](./14_Optimized_Database_Design.md) | Self-managed PostgreSQL schema, identity mappings, mailbox, indexes and migration constraints |
| [15 — Self-Hosted Backend and Supabase Exit](./15_Self_Hosted_Backend_and_Supabase_Exit.md) | Whispr controllers, OIDC, private infrastructure and staged Supabase exit |
| [16 — Cloud Hosting and Deployment](./16_Cloud_Hosting_and_Deployment.md) | Cloud-managed PostgreSQL and object storage, container hosting, IAM, resiliency, costs and provider-neutral choices |
| [17 — Vercel + Render + Optional R2](./17_Render_Vercel_R2_Deployment.md) | Initial deployment preference; text-only mode without object storage; encrypted attachment upload, security and costs |
| [18 — Production Backend Boundary](./18_Production_Backend_Boundary.md) | Current single production path, local demo isolation, deployment contract and migration gates for a future self-hosted backend |

## Scalability and caching reference

[**13 — Scalability and Caching**](./13_Scalability_and_Caching.md) is part of this **same Whispr documentation tree**. It specifies the logical control/delivery/media planes, PostgreSQL mailbox authority, Redis presence and safe metadata caching, client-local encrypted storage, media/CDN caching, idempotency/ACK failure recovery, backpressure, optional regional routing and measurable performance goals. All proposed cache TTLs/SLOs are **unimplemented design candidates**.

## Optimized physical database design

[**14 — Optimized Database Design**](./14_Optimized_Database_Design.md) refines the target schema: normalized device identities and key bundles, pending ciphertext separated from small delivery/ACK idempotency tombstones, transactional event outbox, minimal media-object metadata, targeted per-device and expiry indexes, transactional client-local records, migration gates and realistic partitioning criteria. Example SQL is **design-only**, not an applied database migration.

## Current production boundary (INTERIM DECISION)

The current production path is `/app` with Supabase Auth, PostgreSQL/PostgREST RLS and Supabase Realtime. Atomic multi-row RPC wiring and database policy changes remain release gates, not shipped behavior. The Express/Socket.IO service is local-only; the `/demo` page is opt-in for development and disabled in production, and the Express service refuses production startup.

[**18 — Production Backend Boundary**](./18_Production_Backend_Boundary.md) records the current decision and release gates. The future self-hosted backend remains a separate migration and is not implemented by changing a URL or running both systems as production authorities.

## Self-hosted platform decision (TARGET / NOT IMPLEMENTED)

The current `/app` still uses Supabase; the **target runtime removes Supabase Auth, PostgREST/direct DB APIs, Realtime and Storage**. Whispr owns backend controllers, a private Whispr-controlled PostgreSQL mailbox (cloud-managed acceptable), Socket.IO realtime gateways, and private S3-compatible encrypted object storage. A reviewed self-hosted OIDC provider handles login; Whispr controllers enforce account/device authorization. Optional Redis remains non-authoritative.

[**15 — Self-Hosted Backend and Supabase Exit**](./15_Self_Hosted_Backend_and_Supabase_Exit.md) specifies the architecture and the safe staged migration. Old ciphertext, verified identity mappings and encrypted key backups must be recoverable before decommissioning legacy services.

## Cloud hosting decision (TARGET)

Cloud hosting **does not undo the decision to own Whispr's application and remove Supabase**. The backend/Socket.IO controllers and a reviewed OIDC provider can run in cloud containers, with cloud-managed PostgreSQL, private cloud object storage and optional managed Redis. Whispr retains schema, keys/authorization rules, ciphertext-only retention and client E2EE design. **No cloud resources have been provisioned.**

[**16 — Cloud Hosting and Deployment**](./16_Cloud_Hosting_and_Deployment.md) documents the reference stack, vendor-neutral alternatives, security, WebSocket behavior, backups and cost monitoring.

## Initial deployment profile: Vercel + Render; media optional

The chosen **initial target hosting profile** is **Vercel for Next.js `client/`** and **Render for Whispr-controlled API/Socket.IO, reviewed OIDC and paid PostgreSQL**. **Cloudflare R2 is preferred only once encrypted media sharing is implemented**. No AWS S3 account, R2 bucket or other blob store is necessary for the **text-only MVP**. Render Key Value/Redis remains optional and is never the durable mailbox.

[**17 — Vercel + Render + Optional Cloudflare R2**](./17_Render_Vercel_R2_Deployment.md) is the specific configuration, staged rollout, security, provider limits and cost guide. The [general cloud design](./16_Cloud_Hosting_and_Deployment.md) remains a portability/alternative-provider reference.

## Core decisions

1. **Client-owned history:** protect messages in device-local storage; server retains only encrypted undelivered envelopes and temporary encrypted blobs.
2. **Durable asynchronous transport:** queues, idempotent send, retry, per-device ACK *after local persistence*, expiry and reconnect handling.
3. **Verified identity and reviewed protocol:** current AES-GCM ciphertext authentication is not proof of correspondent identity; avoid custom ratcheting protocols.
4. **Separate recovery:** account password is not a backup decryption key; encrypt before upload and require explicit recovery UX.
5. **Incremental migration:** reconcile real schema and preserve legacy ciphertext until imported/verified; no rewrite of the entire product on a separate branch.

## Documentation update policy

Update architecture, threat model, schema, API, client/server READMEs and tests together when behavior changes. Replace "target" labels only after code + negative security tests demonstrate a feature. Never describe proposed `/v1` endpoints as deployed. Keep historical docs for the demo honest about its distinct backend, insecure defaults and demonstration-only routes.

## Before editing implementation

Read [Architecture](./04_System_Architecture.md) → [Threat Model](./06_Threat_Model.md) → [Data Design](./08_Database_Design.md) → [API Design](./09_API_Design.md) → [Roadmap](./10_Development_Roadmap.md). Document any unresolved decisions as ADRs **inside the existing docs tree when actually needed**; do not generate parallel version trees.
