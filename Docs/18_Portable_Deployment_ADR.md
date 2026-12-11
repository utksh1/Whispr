# ADR: Portable, internet-connected Whispr without Supabase

**Status:** Target for the migration. This ADR does not change the current running application.

## Decision

- One internet-connected web app. No LAN mode, offline login, or required hosting provider. Vercel is the initial choice for Next.js, not a runtime dependency.
- Keep the frontend in `client/`. Run an OCI image for the Whispr API and Socket.IO wherever long-lived HTTP/WebSocket processes are supported. Run the same image behind HTTPS on a VM, a container host, or Kubernetes. Provide Compose for development. Use a standard connection string to a private PostgreSQL instance, self-managed or managed.
- Use Google OpenID Connect directly, behind a backend identity-provider interface. No Supabase Auth and no separately hosted identity broker needed for the first release. Use backend authorization-code flow with state, nonce and PKCE, verified ID tokens and registered redirect URLs. Identify accounts by provider issuer plus subject, never display name or email. Issue a Whispr-managed, revocable browser session; Google access tokens are not Whispr API credentials.
- Prefer `app.example.com` and `api.example.com` over HTTPS, or a same-origin deployment; do not depend on cross-site cookies between unrelated hosting-provider domains. Use a host-only Secure/HttpOnly session cookie scoped to the API, explicit trusted origins and CSRF protections on state-changing requests. Authenticate Socket.IO separately and authorize device membership server-side.
- Keep private keys and durable chat history on client devices. The API owns accounts, conversation membership, device public keys, and a temporary ciphertext mailbox in Postgres. Socket.IO only signals new mail. The sender uses a stable message ID; the receiver persists locally before acknowledging. Use the schema, delivery tombstones, and backpressure described in [Database design](./14_Optimized_Database_Design.md). Do not ship the existing demo authentication or tamper routes as the public API. Choose a reviewed end-to-end protocol before claiming production end-to-end security.

## First production shape and scale-up

Start with one API instance, one Postgres instance, separate DB roles and versioned migrations, structured logs without secrets/message bodies, backups with a tested restore, and liveness/readiness probes. Keep credentials and origins in runtime configuration. Run migrations as an explicit deployment step rather than once per replica. Keep text delivery independent of blob storage; when needed, use a private S3-compatible service for client-encrypted attachments.

Track send-to-durable-enqueue and send-to-ack p95, oldest pending envelope, queue depth, DB saturation, reconnect spikes, and WebSocket counts. Scale stateless API instances behind a load balancer when measurements justify it. Add Redis for Socket.IO fan-out and shared rate limiting, not for durable storage. Use a Postgres-backed event outbox for reliable notifications and support catch-up if fan-out fails. Configure session affinity if Socket.IO HTTP long-polling remains enabled, or use WebSocket-only transport after validating the network trade-off. Delay partitioning and regional replication until measured traffic requires them.

## Migration sequence

1. Introduce portable API configuration, Postgres migrations, container packaging and readiness CI. Use a local Postgres instance in CI; no cloud credentials.
2. Implement Google OIDC and local sessions. Verify provider-subject account mapping; never silently link legacy accounts by email. Add auth, device revocation and origin/CSRF tests.
3. Implement one-to-one device-key lookup, transactional enqueue, device-scoped fetch/ack, expiry, and realtime notifications. Test reconnects, retries and access isolation against real Postgres.
4. Cut the existing web UI over to the API. Exercise the current sign-in, contacts, sending, receiving, reconnect and recovery flows using two browser sessions. Record any feature that cannot be carried forward without a data/recovery decision.
5. Keep a rollback point and validate export, import and access to legacy history/key backups before deleting any production data. Remove Supabase SDK, imports, callback flow, environment settings and hosted runtime calls only after the replacement works. Historical migration references may remain labeled as legacy. No deployments, data migrations, or decommissioning are authorized by this ADR.

## Release verification

Run CI and a staging smoke test on a plain container host with external PostgreSQL and on the intended frontend/API host pair. Verify OAuth callback registration, HTTPS/WebSockets through the reverse proxy, a two-device chat, session and device revocation, mailbox durability through an API restart, and a database backup restore. Document known limitations. A green build alone is not release evidence.
