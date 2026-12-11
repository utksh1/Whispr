# Whispr reference deployment

One Linux host running Docker Compose: **Caddy** terminates HTTPS and WebSockets, the **API** runs as an unprivileged read-only container, and **Postgres** accepts only TLS connections from the two application roles. The web client is a Next.js app hosted on **Vercel** (the default) or on the same host (`--profile web`).

```
browser ──HTTPS──▶ app.example.com  (Vercel, or Caddy → web:3000)
        ──HTTPS/WSS──▶ api.example.com ── Caddy ──▶ api:8080 ──TLS verify-full──▶ db:5432
```

The design is in [Docs/SYSTEM_DESIGN.md](../Docs/SYSTEM_DESIGN.md), and the API's configuration reference is in [api/README.md](../api/README.md). This document covers operating the system.

## Files

| File | Purpose |
|---|---|
| `compose.yaml` | Services: `db`, `migrate` (one-shot), `api`, `caddy` and an optional `web` |
| `caddy/` | Caddy built with the `caddy-ratelimit` module; `sites/api.caddy` and `sites/web.caddy` |
| `postgres/pg_hba.conf` | TLS + SCRAM for `whispr_runtime` and `whispr_migrator` only; everything else is rejected |
| `gen-db-certs.sh` | Creates a private CA and a `db` server certificate in `secrets/` |
| `backup.sh`, `restore.sh` | Logical backup (optionally `age`-encrypted) and a guarded restore |
| `web.Dockerfile` | Self-hosted client image (only for `--profile web`) |

`.env`, `secrets/` and `backups/` are git-ignored.

## 1. DNS and domains

Create A/AAAA records for both names pointing at the host, and open ports 80 and 443 (TCP) plus 443/UDP for HTTP/3. Caddy obtains and renews Let's Encrypt certificates on its own.

**IPv6 and client addresses:** Caddy rate-limits each IPv4 address and each IPv6 /64. That only works if Caddy sees real client addresses. With Docker's default userland proxy, IPv6 clients can all show up as one internal gateway address and share a single rate-limit bucket. If the host serves IPv6, do one of the following:
* Set `"userland-proxy": false` and `"ip6tables": true` in `/etc/docker/daemon.json`.
* Publish only IPv4 (`0.0.0.0:443:443`).

Then confirm the result: the `remote_ip` values in `docker compose logs caddy` should be real (masked) client prefixes.

**The web and API names must share a registrable domain**, for example `app.example.com` and `api.example.com`. The session cookie is `__Host-whispr_session` with `SameSite=Lax; HttpOnly; Secure`, set on the API name. Browsers send it with the client's credentialed requests only when the two names are same-site. A `*.vercel.app` client talking to an `example.com` API cannot sign in.

## 2. Google OAuth client

In Google Cloud Console → APIs & Services → Credentials, create an **OAuth client ID** of type *Web application*:

* **Authorized redirect URI:** `https://api.example.com/auth/google/callback`. This must match exactly: the API derives it from `WHISPR_API_ORIGIN`.
* **Authorized JavaScript origins:** none are needed, because sign-in is a top-level redirect served by the API.
* **Scopes:** only `openid` is requested. Whispr stores Google's `sub`; it does not store the email address or the name.

Use a separate OAuth client for staging, with its own redirect URI.

## 3. Secrets and least privilege

```sh
cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
openssl rand -hex 32   # three times: POSTGRES_PASSWORD, DB_MIGRATOR_PASSWORD, DB_RUNTIME_PASSWORD
deploy/gen-db-certs.sh
```

* **Three database identities:**
  * `postgres` is reachable only through the Unix socket inside the container, for initialization and backups. Postgres refuses it over TCP.
  * `whispr_migrator` owns the schema and is used only by the one-shot `migrate` container.
  * `whispr_runtime` has column-level DML grants and no DDL. `/readyz` fails if its grants drift from `REQUIRED_GRANTS` in `api/src/schema.js`.
* **Database password lifetime:** the passwords are applied when the database volume is first initialized. Changing them in `.env` afterwards has no effect. To rotate one, run `ALTER ROLE … PASSWORD` as `postgres`, then update `.env` and restart.
* **TLS key handling:** the API and the migrator verify the database certificate against `secrets/db-ca.crt` and the host name `db`. Once the server certificate is issued, move `db-ca.key` off the host.
* **Certificate renewal:** the server certificate is valid for 825 days and the CA for 10 years. Before the server certificate expires:
  1. Bring `db-ca.key` back.
  2. Run `deploy/gen-db-certs.sh --reissue`.
  3. Run `docker compose … restart db api`.
  4. Take the key offline again.

  To check the expiry date, run `openssl x509 -enddate -noout -in deploy/secrets/db-server.crt`.
* **Container hardening:** the `api`, `migrate` and `web` containers run as non-root with a read-only root filesystem, no Linux capabilities and `no-new-privileges`. Caddy runs the same way, except that it keeps `NET_BIND_SERVICE` to bind ports 80 and 443. Its rate-limit module is pinned to a commit in `caddy/Dockerfile`; review the diff before bumping it. The database network is `internal`: it has no route to the internet, and Postgres publishes no port.
* **Where secrets live:** keep `.env` in your secret manager or configuration management, never in git. In CI, use protected environment secrets.

## 4. First deploy

```sh
docker compose -f deploy/compose.yaml --env-file deploy/.env up -d --build
docker compose -f deploy/compose.yaml --env-file deploy/.env ps          # db and api healthy, migrate exited 0
curl -s -o /dev/null -w '%{http_code}\n' https://api.example.com/v1/me   # 401
```

To serve the client from this host, set `CADDY_SITES=*.caddy` in `.env` and add `--profile web` to every command. `NEXT_PUBLIC_WHISPR_API_ORIGIN` is compiled into the image as `https://$API_DOMAIN`. `sites/web.caddy` sends a baseline Content-Security-Policy:
* `connect-src` allows only the site itself and the API.
* `frame-ancestors 'none'` blocks framing.
* `object-src` and `base-uri` are set to `'none'`.

That policy still permits inline scripts, which Next.js needs, until the client sets a nonce-based policy itself. On Vercel, the client has to send its own policy.

### Encrypted media (optional)

Photos and files are encrypted in the browser and stored as ciphertext in S3-compatible storage for 14 days (`Docs/SYSTEM_DESIGN.md` §8.3). Media bytes go straight between browsers and the store; the API only signs URLs.

* **Self-hosted (SeaweedFS on this host):** point a DNS name such as `media.example.com` at the host and set in `.env`:
  * `CADDY_MEDIA=media.caddy` and `MEDIA_DOMAIN=media.example.com`
  * `MEDIA_S3_ENDPOINT=http://media:8333` and `MEDIA_S3_PUBLIC_ENDPOINT=https://media.example.com`
  * `MEDIA_S3_ACCESS_KEY_ID` (`openssl rand -hex 20`) and `MEDIA_S3_SECRET_ACCESS_KEY` (`openssl rand -hex 32`)

  Then add `--profile media` to every command. Back up the `media-data` volume only if you need files to survive a host loss within their 14 days; message history itself never depends on it.
* **Hosted store (Cloudflare R2, Backblaze B2, AWS S3):** create an access key limited to one bucket, set `MEDIA_S3_ENDPOINT` to the store's endpoint origin (for R2 also `MEDIA_S3_REGION=auto`), and leave `CADDY_MEDIA=none.caddy`. Add a lifecycle rule that deletes objects after 15 days as a backstop for the sweeper.

Either way, create the bucket and its CORS rule (which allows only `https://$WEB_DOMAIN`) once, and again whenever `WEB_DOMAIN` changes:

```sh
docker compose -f deploy/compose.yaml --env-file deploy/.env --profile media run --rm api node src/media-setup.js
```

The self-hosted web client's CSP allows the media origin automatically. On Vercel, add it to the client's own `connect-src`, together with `media-src blob:`.

### Calls relay (optional)

Calls connect browser to browser. Between many home and mobile networks that needs a relay; without one, such calls end with "Could not connect". To run coturn on this host:

1. Open UDP and TCP port 3478 and UDP ports 49160-49400 in the host firewall.
2. In `.env`, set `TURN_SECRET` (`openssl rand -hex 32`), `TURN_URLS=turn:api.example.com:3478?transport=udp,turn:api.example.com:3478?transport=tcp` and `STUN_URLS=stun:api.example.com:3478`. Behind NAT (most cloud VMs), also set `TURN_EXTERNAL_IP` to the public address.
3. Add `--profile calls` to every command.

The relay runs with host networking, forwards only encrypted media, refuses to relay to private, loopback and link-local addresses, and limits allocations. TLS on the relay (`turns:`) is not configured; media is end-to-end encrypted either way, but some strict firewalls allow only TLS on port 443.

### Client on Vercel

* Set **Root Directory** to `client`.
* For Production, set `NEXT_PUBLIC_WHISPR_API_ORIGIN=https://api.example.com` and assign the custom domain `app.example.com`.
* **Previews cannot sign in against production.** Every preview URL is a different origin and is not same-site with the API, and the API accepts exactly one `WHISPR_WEB_ORIGIN`. To exercise sign-in on previews:
  * Run a staging stack, for example `api.staging.example.com`, with `WHISPR_WEB_ORIGIN=https://preview.staging.example.com`.
  * Assign that domain to the preview branch in Vercel.
  * Give the branch `NEXT_PUBLIC_WHISPR_API_ORIGIN=https://api.staging.example.com`.
* A Vercel preview's status is a provider signal, not CI. The required GitHub checks are listed in §9.

## 5. Health probes and logs

| Probe | Meaning | Where it answers |
|---|---|---|
| `GET /livez` | The process is up | Inside the network (`api:8080`); Caddy answers 404 publicly |
| `GET /readyz` | DB reachable, migration history matches this image, runtime grants intact; 503 otherwise | Compose healthcheck and Caddy's active health check |

* **Logs** are JSON lines on stdout (`docker compose logs`), rotated by Docker at 10 MB × 5 files.
* **The API** never logs tokens, cookies, message payloads or key material.
* **Caddy's access and error logs:**
  * Request headers are dropped (Caddy redacts cookies and authorization anyway). The sign-in redirect's `Location` header, which carries `state`, `nonce` and the PKCE challenge, is dropped too.
  * `code`, `state` and `iss` are removed from query strings.
  * Client IPs are truncated to /16 (IPv4) and /32 (IPv6).
* **Postgres** logs connections, not queries.
* **Shipping logs elsewhere:** keep these filters in place, because IP addresses and timing are sensitive metadata for a messenger.

**Alerting:** use the thresholds in [Docs/SCALABILITY_BASELINE.md](../Docs/SCALABILITY_BASELINE.md):
* p95 send latency above 250 ms
* send→ACK above 1 s
* 5xx rate above 0.5%
* DB CPU above 70%
* oldest pending delivery for a connected device above 5 s

## 6. Upgrades and rollback

1. **Back up first:** run `deploy/backup.sh`.
2. **Deploy a pinned image:** set `WHISPR_API_IMAGE=…@sha256:<digest>` (or `git pull` and use `--build`), then run `up -d`. `migrate` runs and exits before the new `api` starts. The old container stops with SIGTERM: it refuses new requests, closes sockets, and has 12 s to drain. Clients reconnect on their own and re-fetch their mailbox, so a hint missed during the restart loses no messages.
3. **Verify:** the healthcheck should report healthy (`/readyz` 200) and `https://api…/v1/me` should return 401. Then watch the logs for 5xx responses.

**Rolling back:**
* **Releases that add no migration:** redeploy the previous image digest.
* **Releases that add a migration:** an older image reports not-ready, because `/readyz` requires the migration history to match the image exactly. Migrations are forward-only, so:
  1. Set `WHISPR_API_IMAGE` in `.env` to the previous image digest.
  2. Run `deploy/restore.sh <pre-upgrade backup> --yes` (§7). It runs that image's migrator and starts that image.

  To keep this rare, ship schema changes in their own small releases.

## 7. Backups and restore

* **Running backups:** `deploy/backup.sh [dir]` writes a `pg_dump` custom-format file and reads the whole archive back to catch truncation. A failed run leaves no partial or unencrypted file behind. Set `BACKUP_AGE_RECIPIENT` to encrypt it with [age](https://age-encryption.org); an unencrypted dump prints a warning. Run it from cron, then copy the files off the host.
* **What a dump contains:**
  * Google subject IDs, handles and display names.
  * Public keys.
  * Hashed session tokens.
  * Pending **ciphertext** mailbox rows. They expire within 14 days, and the server cannot read them.
* **What a dump does not contain:** message history and private keys. Those live only on users' devices.
* **Restoring:** `deploy/restore.sh <file> --yes` does the following:
  1. Checks that the backup can be read in full.
  2. Stops the API.
  3. Restores in a single transaction.
  4. **Revokes every session.**
  5. Re-runs migrations.
  6. Starts the API.

  If any step fails after the API stops, the script says so and leaves the API stopped. Don't start it by hand: fix the cause and rerun `restore.sh`, because otherwise sessions from the backup would be live again.

  For an `.age` file, set `AGE_IDENTITY` first.

**Post-restore checklist:**
1. The API reports healthy (`/readyz` 200).
2. Every user must sign in again. This is deliberate: sign-outs made after the backup would otherwise come back to life.
3. **Device revocations made after the backup are lost.** Tell users to check their device list and revoke anything unexpected. If the logs show which device was revoked and when, re-apply that revocation before reopening.
4. Messages sent after the backup and not yet acknowledged are gone from the server. Senders' outboxes keep unacknowledged messages, and recipients drop duplicates by message ID.

**Restore drills:** rehearse a restore every quarter into a scratch stack (a copy of `deploy/` started with a different `-p` project name).

## 8. Scaling past one host

Follow [Docs/SCALABILITY_BASELINE.md](../Docs/SCALABILITY_BASELINE.md):
* Add API replicas behind Caddy. Every replica runs `LISTEN` and the sweeper, and no sticky sessions are needed.
* Move Postgres to a managed instance with `verify-full` TLS: point `DB_HOST` and `DB_CA_FILE` at the provider and its CA.
* Put PgBouncer in transaction mode in front of the pool only. `LISTEN` needs a direct connection.

## 9. CI checks to require on `main`

| Workflow | Job | What it checks |
|---|---|---|
| `ci.yml` | Web client | Lint, tests and build |
| `api.yml` | `unit` | API and protocol unit tests |
| `api.yml` | `postgres` | Migrations against real Postgres, integration tests and the load regression |
| `api.yml` | `container` | Image smoke test: probes, non-root user, repeat migrations, SIGTERM |
| `api.yml` | `deploy` | This stack behind Caddy over HTTPS: TLS-only database, probe hiding, auth rate limit, backup and restore |

`api.yml` runs on every pull request with no path filters, so these checks always report and are safe to mark required. Real Google sign-in and public Let's Encrypt issuance can only be exercised on a staging host. Record those results separately from CI.

## API on Vercel (serverless, optional)

The API can also run as a Vercel project (`api/` as the root directory; `api/vercel.json`), with the client
serving it on the same origin. Trade-offs against the Compose deployment: no WebSocket hints (clients poll every
few seconds; build the client with `NEXT_PUBLIC_WHISPR_REALTIME=off`), cleanup runs once a day from Vercel Cron,
and background push is off.

* **API project settings:** `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_RUNTIME_USER`, `DB_RUNTIME_PASSWORD`; `DB_CA_PEM`
  (the database's CA or self-signed certificate as text, for verified TLS); `DB_CONNECT_TIMEOUT_MS` for a distant
  database; `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; `WHISPR_API_ORIGIN` and `WHISPR_WEB_ORIGIN` both set to the
  client's origin (e.g. `https://client.example.com`); `CRON_SECRET` (24+ random bytes).
* **Client project settings:** `WHISPR_API_PROXY` (the API project's `*.vercel.app` URL),
  `NEXT_PUBLIC_WHISPR_API_ORIGIN` (the client's own origin) and `NEXT_PUBLIC_WHISPR_REALTIME=off`.
* **Database:** provision the roles with `api/db/provision.sql` and run `node src/migrate.js` as the migrator
  from a trusted machine before the first deploy and after each migration is added.
* **Google:** the authorized redirect URI is `https://<client origin>/auth/google/callback`.
