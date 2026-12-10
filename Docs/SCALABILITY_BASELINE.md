# Scalability baseline and scale-out thresholds

Issue #37. Measured with `api/load/run.js` against **one API process and one PostgreSQL 16**, both local. The design rationale is in [SYSTEM_DESIGN.md §10](./SYSTEM_DESIGN.md#10-deployment-and-scaling).

## How to reproduce

```sh
cd api
npm ci && (cd ../client && npm ci)   # the driver uses the real browser crypto modules
scripts/with-test-db.sh node --no-warnings load/run.js --users 200 --messages 10 --offline 5
```

The script provisions a throwaway database and starts `src/server.js` and `dev/mock-oidc.js`. It signs every user in through the real OIDC code path and registers one device each, then runs two phases:

1. **Burst.** Every user sends `--messages` envelopes to other users, `--concurrency` sends at a time. Receivers are connected by Socket.IO; on each `mailbox` hint they fetch, verify, decrypt and ACK.
2. **Missed notifications plus a reconnect storm.** All sockets disconnect, every user sends `--offline` more messages, then all clients reconnect at once and drain their mailboxes.

The run fails (exit 1) on any lost message, unacknowledged message or request error.

## Baseline (2026-12-10)

**Environment:** Apple M4 laptop, PostgreSQL in a 4-vCPU Colima VM, API pool `DB_POOL_MAX=20`. The 200 simulated clients run in a **single Node process on the same machine**, and that process does all the HPKE sealing and opening and the ECDSA signing and verification. The client side competes with the server for CPU, so these latencies are an **upper bound** on the server's share.

| Measure | Result |
| --- | --- |
| Users / connected sockets | 200 / 200 |
| Burst | 2,000 messages in 3.9 s, **518 messages/s** (one API process) |
| Send → enqueue (HTTP 202, includes client crypto) | p50 **59 ms** · p95 **91 ms** · p99 125 ms |
| Send → recipient ACK (hint, fetch, verify, decrypt, ACK) | p50 **267 ms** · p95 **443 ms** · p99 491 ms |
| Oldest pending delivery during the burst | 474 ms |
| Reconnect storm: 200 sockets, 1,000 queued envelopes | drained in **326 ms**, **0 lost** |
| PostgreSQL commits during the burst | 20,114 (about 10 per message across send, fetch, ACK and session checks) |
| Errors | 0 |

**Missed notifications do not lose messages.** In the storm phase every message was sent while its recipient had no socket, so no hint could be delivered. All 1,000 arrived on reconnect, because clients always sweep the mailbox from the oldest pending row (§8 of the design).

## Scale-out thresholds

Track these from the API's per-request JSON logs (`route`, `status`, `ms`) and PostgreSQL statistics. Act when a threshold holds for **15 minutes** at peak.

| Signal | Threshold | First action |
| --- | --- | --- |
| p95 `message.send` latency | > 250 ms | Check DB CPU and pool wait first. If the DB is healthy, add an API replica. |
| p95 send → ACK (both parties online) | > 1 s | Check NOTIFY listener health (`notify_listener_unavailable` logs) and replica CPU |
| Oldest pending delivery for **connected** devices | > 5 s | Notification path problem: verify each replica's LISTEN connection |
| 5xx rate | > 0.5 % of requests | Investigate before scaling; scaling hides bugs |
| PostgreSQL CPU | > 70 % | Scale Postgres vertically, then add PgBouncer (transaction mode) for the pooled connections |
| Pool wait (requests waiting for a connection) | Sustained, or `DB_POOL_MAX × replicas` near `max_connections − 20` | Add PgBouncer, don't raise `max_connections` |
| Connected sockets per replica | > 5,000 (**provisional, not yet measured**) | Add a replica, then re-measure memory per socket at that size |
| `pending_envelopes` rows | > 1 million or > 5 GB | Review TTL and quota policy before considering partitioning by recipient |

## Scaling steps, in order

1. **Add API replicas** behind the load balancer. No sticky sessions are needed: Socket.IO is WebSocket-only, so there's no long-polling handshake to pin. Every replica `LISTEN`s, so a NOTIFY from any replica's committed transaction reaches the socket wherever it is connected. The sweeper uses `FOR UPDATE SKIP LOCKED`, so all replicas can sweep concurrently.
2. **Scale PostgreSQL vertically**, then add **PgBouncer** in transaction mode for the request pool. Keep each replica's single `LISTEN` connection **direct**, because LISTEN does not work through transaction pooling.
3. **Only if measurements demand it:** add a non-authoritative Redis pub/sub for hints, which removes the per-replica LISTEN connection, or partition `pending_envelopes` by recipient-device hash. PostgreSQL stays the source of truth for mail in every case; a dropped hint must never lose a message.

**Deferred until a measured need:** sharding, multi-region, and attachment storage.

## Known gaps in this baseline

* Socket capacity was measured only up to 200 connections. The 5,000-per-replica threshold is a planning estimate.
* The load driver shares a machine with the server. Use a separate driver host for a production-grade baseline.
* The figures are for one region with a local database and include no network RTT. Add the measured client-to-API RTT when comparing against production.
