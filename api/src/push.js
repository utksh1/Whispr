import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { transaction } from './db.js';
import { HttpError } from './http-kit.js';
import * as v from './validate.js';

/** A device that is online ACKs well inside this window, so only offline devices are pushed. */
export const PUSH_DELAY_SECONDS = 8;
export const PUSH_INTERVAL_MS = 4_000;
const PUSH_TTL_SECONDS = 86_400;
const JWT_LIFETIME_SECONDS = 12 * 3600;
const SEND_TIMEOUT_MS = 10_000;
const SEND_CONCURRENCY = 20;
const BATCH = 500;
const MAX_ENDPOINT_BYTES = 1024;
/** Endpoints must belong to a browser push service: the API never POSTs to arbitrary URLs. */
const PUSH_HOSTS = ['fcm.googleapis.com', '.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com'];
/**
 * Push service answers meaning the subscription will never work again. 403 is not one of them: services
 * also use it for our own VAPID problems, and deleting on it would wipe every subscription of that service.
 */
const GONE = new Set([404, 410]);
const UNIQUE_VIOLATION = '23505';

/** Reads the VAPID key pair. Returns null when push is not configured (it is optional). */
export function pushConfig(env) {
  const publicKey = env.WEB_PUSH_PUBLIC_KEY?.trim();
  const privateKey = env.WEB_PUSH_PRIVATE_KEY?.trim();
  if (!publicKey && !privateKey) return null;
  if (!publicKey || !privateKey) throw new Error('WEB_PUSH_PUBLIC_KEY and WEB_PUSH_PRIVATE_KEY must be set together');
  const subject = env.WEB_PUSH_SUBJECT?.trim() ?? '';
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
    throw new Error('WEB_PUSH_SUBJECT must be a mailto: address or https: URL');
  }
  const point = Buffer.from(publicKey, 'base64url');
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey) || point.length !== 65 || point[0] !== 4) {
    throw new Error('WEB_PUSH_PUBLIC_KEY must be an uncompressed P-256 point (base64url)');
  }
  const jwk = { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url') };
  let key;
  try {
    key = createPrivateKey({ format: 'jwk', key: { ...jwk, d: privateKey } });
    const probe = Buffer.from('whispr-vapid-check');
    const publicKeyObject = createPublicKey({ format: 'jwk', key: jwk });
    const signature = sign('sha256', probe, { key, dsaEncoding: 'ieee-p1363' });
    if (!verify('sha256', probe, { key: publicKeyObject, dsaEncoding: 'ieee-p1363' }, signature)) throw new Error();
  } catch {
    throw new Error('WEB_PUSH_PRIVATE_KEY must be the private half of WEB_PUSH_PUBLIC_KEY');
  }
  return { publicKey, subject, key };
}

/** Validates a browser push endpoint: https, default port, no credentials, a known push service host. */
export function pushEndpoint(value) {
  const invalid = () => new HttpError(400, 'invalid_push_endpoint');
  if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_ENDPOINT_BYTES) throw invalid();
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  const host = url.hostname;
  const known = PUSH_HOSTS.some(allowed => allowed.startsWith('.') ? host.endsWith(allowed) : host === allowed);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !known || url.href !== value) {
    throw invalid();
  }
  return value;
}

/** RFC 8292 VAPID authorization for one push service origin. */
export function vapidAuthorization(config, endpoint, now = Math.floor(Date.now() / 1000)) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = encode({ typ: 'JWT', alg: 'ES256' }) + '.' +
    encode({ aud: new URL(endpoint).origin, exp: now + JWT_LIFETIME_SECONDS, sub: config.subject });
  const signature = sign('sha256', Buffer.from(unsigned), { key: config.key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${config.publicKey}`;
}

/** Sends one empty push (RFC 8030). Returns the push service's HTTP status, or 0 on a network failure. */
export async function sendPush(config, endpoint, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: { Authorization: vapidAuthorization(config, endpoint), TTL: String(PUSH_TTL_SECONDS),
        Urgency: 'high', Topic: 'mailbox', 'Content-Length': '0' },
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}

export function pushService(pool, config) {
  return {
    settings: () => (config ? { enabled: true, publicKey: config.publicKey } : { enabled: false }),

    async subscribe(session, body) {
      if (!config) throw new HttpError(409, 'push_unavailable');
      const endpoint = pushEndpoint(v.object(body, 'body').endpoint);
      try {
        // A browser has one endpoint per origin: if another device in this browser still holds it, move it here.
        // Two statements, because a data-modifying CTE would run its DELETE after the INSERT.
        await transaction(pool, async db => {
          await db.query('DELETE FROM whispr_app.push_subscriptions WHERE endpoint = $2 AND device_id <> $1',
            [session.deviceId, endpoint]);
          await db.query(`INSERT INTO whispr_app.push_subscriptions (device_id, endpoint) VALUES ($1, $2)
            ON CONFLICT (device_id) DO UPDATE SET endpoint = EXCLUDED.endpoint, updated_at = now()`,
          [session.deviceId, endpoint]);
        });
      } catch (error) {
        // Two devices claiming one endpoint at the same instant: the loser retries on its next visit.
        if (error?.code === UNIQUE_VIOLATION) throw new HttpError(409, 'push_endpoint_conflict');
        throw error;
      }
      return { subscribed: true };
    },

    async unsubscribe(session) {
      await pool.query('DELETE FROM whispr_app.push_subscriptions WHERE device_id = $1', [session.deviceId]);
    },
  };
}

/**
 * Claims deliveries whose push is due and pushes each affected device once. SKIP LOCKED lets every
 * replica run this concurrently. Pushes are best effort: a lost push only delays the alert until the
 * user next opens Whispr, because the mailbox still holds the message.
 */
export async function dispatchPushOnce(pool, config, send = endpoint => sendPush(config, endpoint),
  isStopping = () => false) {
  const { rows } = await pool.query(`WITH due AS (
      SELECT message_id, recipient_device_id FROM whispr_app.deliveries
      WHERE push_at <= now() ORDER BY push_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
    ), cleared AS (
      UPDATE whispr_app.deliveries d SET push_at = NULL FROM due
      WHERE d.message_id = due.message_id AND d.recipient_device_id = due.recipient_device_id
      RETURNING d.recipient_device_id, d.state
    ) SELECT DISTINCT s.device_id, s.endpoint FROM cleared c
      JOIN whispr_app.push_subscriptions s ON s.device_id = c.recipient_device_id
      WHERE c.state = 'pending'`);
  const result = { sent: 0, gone: 0, rejected: 0, failed: 0 };
  for (let i = 0; i < rows.length && !isStopping(); i += SEND_CONCURRENCY) {
    await Promise.all(rows.slice(i, i + SEND_CONCURRENCY).map(async row => {
      const status = await send(row.endpoint);
      if (status >= 200 && status < 300) result.sent += 1;
      else if (status === 401 || status === 403) result.rejected += 1;
      else if (!GONE.has(status)) result.failed += 1;
      else {
        result.gone += 1;
        // A failed cleanup must not stop the rest of the batch; the next 410 retries it.
        await pool.query('DELETE FROM whispr_app.push_subscriptions WHERE device_id = $1 AND endpoint = $2',
          [row.device_id, row.endpoint]).catch(() => { result.failed += 1; });
      }
    }));
  }
  return result;
}

/** Runs the dispatcher on an interval. The returned stop function waits for a batch in flight. */
export function startPushDispatcher(pool, config, log, intervalMs = PUSH_INTERVAL_MS) {
  let current = null;
  let stopping = false;
  const timer = setInterval(() => {
    if (current || stopping) return;
    current = dispatchPushOnce(pool, config, undefined, () => stopping)
      .then(result => {
        // Rejections usually mean our VAPID keys or WEB_PUSH_SUBJECT are wrong, not a churned subscription.
        if (result.rejected) log.warn('push_rejected', result);
        else if (result.gone || result.failed) log.info('push', result);
      })
      .catch(error => {
        log.warn('push_dispatch_failed', { code: /^[A-Z0-9]{5}$/.test(error?.code ?? '') ? error.code : 'internal' });
      })
      .finally(() => { current = null; });
  }, intervalMs);
  timer.unref();
  return async () => {
    stopping = true;
    clearInterval(timer);
    await current;
  };
}
