# Production Backend Boundary

**Status:** Accepted as the interim production boundary for the current repository revision  
**Scope:** `/app`, `/demo`, `client/`, and `server/`

## Decision

Whispr has one production messaging path today: the Next.js **`/app`** backed by **Supabase Auth, PostgreSQL/PostgREST with Row Level Security, and Supabase Realtime**.

The Express/Socket.IO service under `server/` is a **local-only demo/test harness**. It is not a second production API, identity provider, or source of truth. The `/demo` UI is disabled by default, requires an explicit development-only flag, and is always disabled in production. The Express service refuses to start when `NODE_ENV=production`.

This is an interim decision. It does **not** claim that the future self-hosted Whispr API/OIDC/mailbox architecture in [Self-Hosted Backend and Supabase Exit](./15_Self_Hosted_Backend_and_Supabase_Exit.md) is implemented.

## Current production request and trust flow

1. Supabase Auth issues and refreshes the user's session.
2. The browser uses the Supabase publishable key and the user's session. No service-role key or database credential is shipped to the browser.
3. PostgreSQL RLS is the authorization boundary for profile, key, backup, and message rows. Client-side filtering is only presentation logic and is never treated as authorization.
4. **Pending release gate, not current behavior:** sensitive multi-row state changes such as public-key rotation must move to a narrowly scoped database RPC that derives the caller from `auth.uid()` and commits atomically. The RPC and client wiring are tracked separately.
5. Supabase Realtime is a notification channel. The database remains authoritative; clients reload authorized message rows after an event or reconnect.
6. Message encryption/decryption remains in the browser. The server stores encrypted message payloads and metadata, not plaintext.

The RLS migrations and database RPCs must be applied to the Supabase project before the corresponding client changes are deployed. In particular, the profile-column grants, message participant policies, atomic key-rotation RPC, and canonical message-schema migrations are release gates tracked by the related security issues/PRs. Do not treat this document as proof that those migrations have already been applied to a hosted project.

## Local demo isolation

- `NEXT_PUBLIC_ENABLE_DEMO_SURFACE` defaults to false. It is honored only when `NODE_ENV=development`.
- The demo page calls the separate Express API and uses its own demo accounts and sessions. Those accounts are not production Supabase identities.
- `ENABLE_DEMO_TOOLS` defaults to false. The ciphertext-tampering endpoint is registered only when explicitly enabled for a local demonstration.
- The Express entry point always binds to `127.0.0.1` and refuses all production startup. Do not deploy it as the `/app` backend or point production browser traffic at it.
- Demo JWTs, demo filesystem storage, demo key records, and demo ciphertext history must never be imported into the production Supabase account/message store.
- The privileged Next.js `/api/admin` demo endpoint is denied in production regardless of `ENABLE_DEMO_ADMIN`; if enabled in development, bind Next.js to loopback and use a separate disposable Supabase project. Never reuse production accounts, traffic or data.
- Keep the demo test fixtures and credentials separate from production user data. Never enable demo tools against a production database.

## Deployment contract

| Component | Current production role | Local demo role |
| --- | --- | --- |
| Next.js `client/` | Hosts the product `/app` | Hosts the optional `/demo` UI |
| Supabase Auth | Production authentication and sessions | Not used by Express demo accounts |
| Supabase PostgreSQL + RLS | Production profile/key/message authorization and persistence | Not used by Express demo accounts |
| Supabase RPC | Pending atomic key-rotation release gate; not asserted deployed | Not used by Express demo accounts |
| Supabase Realtime | Production message change notifications | Not used by Express demo sockets |
| Express/Socket.IO `server/` | **Not deployed** | Local demo/test harness only |

Production deployment should build `client/`, configure the required Supabase project and migrations, and leave `NEXT_PUBLIC_ENABLE_DEMO_SURFACE=false`. Do not deploy `server/` as a production service. The browser-visible Supabase publishable key is not a secret; all database grants and RLS policies must remain least-privilege.

## Migration to the future self-hosted backend

The [approved portable-backend roadmap](https://github.com/utksh1/Whispr/issues/34) removes Supabase. This document covers only the temporary pre-cutover boundary. A move away from Supabase is a separate architecture migration, not a toggle. It must not be attempted by simply changing `NEXT_PUBLIC_API_URL`. Before cutover, implement and test:

- Direct Google OIDC with Whispr server-side token validation, stable account mapping, and revocable sessions.
- Device enrollment, identity verification, revocation, and recovery migration.
- A single authenticated Whispr API with server-side authorization and transactional database operations.
- Durable encrypted mailbox/outbox/ACK semantics and reconnect catch-up.
- A reviewed E2EE session protocol with safe local state persistence.
- Import and verification of existing user identities, public keys, encrypted backups, and message history.
- A staged cutover, rollback plan, backup/restore drills, and negative authorization tests.

Until these gates pass, Supabase remains the only production auth/data path. Do not run both backends as competing production authorities.

## Release gates

- Apply all current Supabase migrations to a clean local database and an upgraded fixture database.
- Run pgTAP tests for profile email privacy, message participant RLS, message schema alignment, and atomic key rotation.
- Run client tests and production build with `NEXT_PUBLIC_ENABLE_DEMO_SURFACE=false`.
- Verify `/demo` is disabled in a production build even if the demo flag is mistakenly set to true.
- Verify the Express server exits at startup under `NODE_ENV=production`.
- Verify no production browser request targets the Express demo API.
- Review every RLS policy and grant on the deployed Supabase project; local migration files alone do not prove hosted project state.

## Related documents

- [System Architecture](./04_System_Architecture.md)
- [Self-Hosted Backend and Supabase Exit](./15_Self_Hosted_Backend_and_Supabase_Exit.md)
- [Client Setup](../client/README.md)
- [Server Setup](../server/README.md)
