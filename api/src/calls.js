import { createHmac } from 'node:crypto';
import { NOTIFY_MAILBOX, hintSender, transaction } from './db.js';
import { HttpError } from './http-kit.js';
import { rateLimiter } from './rate-limit.js';
import * as v from './validate.js';

/** Signals are only useful while a call is being set up; anything older is dropped. */
export const SIGNAL_TTL = '2 minutes';
export const MAX_SIGNAL_BYTES = 32 * 1024;
const MAX_FANOUT = 20;
const MAX_FETCH = 50;
const DEFAULT_TURN_TTL_SECONDS = 3600;
const STUN_URL = /^stuns?:[A-Za-z0-9.-]+(:\d{1,5})?$/;
const TURN_URL = /^turns?:[A-Za-z0-9.-]+(:\d{1,5})?(\?transport=(udp|tcp))?$/;

function urlList(value, pattern, name) {
  const urls = (value ?? '').split(',').map(url => url.trim()).filter(Boolean);
  if (urls.some(url => !pattern.test(url))) throw new Error(name + ' must be a comma-separated list of host[:port] URLs');
  return urls;
}

/**
 * Reads the optional ICE settings. TURN uses time-limited credentials derived from a secret shared with
 * coturn (`use-auth-secret`), so the API never stores per-user relay passwords. Returns null for neither.
 */
export function iceConfig(env) {
  const stun = urlList(env.STUN_URLS, STUN_URL, 'STUN_URLS');
  const turn = urlList(env.TURN_URLS, TURN_URL, 'TURN_URLS');
  const secret = env.TURN_SECRET?.trim() ?? '';
  if (turn.length && secret.length < 32) throw new Error('TURN_SECRET (32+ characters) must be set with TURN_URLS');
  if (!turn.length && secret) throw new Error('TURN_URLS must be set with TURN_SECRET');
  const ttl = Number(env.TURN_TTL_SECONDS ?? DEFAULT_TURN_TTL_SECONDS);
  if (!Number.isInteger(ttl) || ttl < 600 || ttl > 86400) throw new Error('TURN_TTL_SECONDS must be 600-86400');
  return stun.length || turn.length ? { stun, turn, secret, ttl } : null;
}

/** Validates one sealed signal and checks its header against the authenticated sender and request. */
function checkSignal(item, ctx) {
  v.object(item, 'signal');
  const recipientDevice = v.uuid(item.recipientDeviceId, 'recipient_device_id');
  const envelope = v.object(item.envelope, 'signal_envelope');
  const header = v.object(envelope.header, 'signal_header');
  const expected = { t: 'whispr.signal.v1', v: 1, senderAccount: ctx.accountId, senderDevice: ctx.deviceId, recipientDevice };
  for (const [key, value] of Object.entries(expected)) {
    if (header[key] !== value) throw new HttpError(400, 'signal_header_mismatch');
  }
  if (![ctx.recipientAccountId, ctx.accountId].includes(header.recipientAccount)) {
    throw new HttpError(400, 'signal_header_mismatch');
  }
  v.uuid(header.call, 'signal_call');
  v.int(header.prekeyId, 'signal_prekey_id', 1, 2 ** 31 - 1);
  v.int(header.sentAt, 'signal_sent_at', 0, Number.MAX_SAFE_INTEGER);
  if (Object.keys(header).length !== 9 || Object.keys(envelope).length !== 4) throw new HttpError(400, 'invalid_signal');
  v.b64u(envelope.enc, 'signal_enc', 87);
  v.b64u(envelope.ct, 'signal_ct');
  v.signature(envelope.sig, 'signal_sig');
  const payload = JSON.stringify(envelope);
  if (Buffer.byteLength(payload) > MAX_SIGNAL_BYTES) throw new HttpError(413, 'signal_too_large');
  return { recipientDevice, recipientAccount: header.recipientAccount, payload };
}

/** Signals one account may send to one other account per minute: a call needs a handful. */
const PAIR_PER_MINUTE = 30;
/** Signals waiting for one device; beyond this the device is being flooded and new ones are refused. */
const MAX_PENDING_PER_DEVICE = 50;

/**
 * `ice`: the configuration from iceConfig(), or null when calls use direct connections only.
 * `limiter`: a rateLimiter() for per-pair limits (one per replica, like the route limits).
 */
/** `hints`: whether a realtime server LISTENs for NOTIFY hints (false when clients poll). */
export function callService(pool, ice, { limiter = rateLimiter(), hints = true } = {}) {
  const notify = hintSender(hints);
  return {
    /**
     * ICE servers for one call. The TURN username is `<expiry>:<per-account tag>`, an HMAC of the account
     * under the TURN secret, so coturn's per-user quota binds to an account without naming it.
     */
    iceServers(session) {
      const iceServers = (ice?.stun ?? []).map(urls => ({ urls }));
      if (!ice?.turn.length) return { iceServers };
      const expiresAt = Math.floor(Date.now() / 1000) + ice.ttl;
      const tag = createHmac('sha256', ice.secret).update('whispr-turn-user:' + session.accountId).digest('hex').slice(0, 24);
      const username = `${expiresAt}:${tag}`;
      const credential = createHmac('sha1', ice.secret).update(username).digest('base64');
      return { iceServers: [...iceServers, { urls: ice.turn, username, credential }], expiresAt };
    },

    /**
     * Relays sealed signals to active devices of the peer or of the caller's own account (to stop the
     * caller's other devices ringing along). Unlike messages, any subset of devices may be addressed.
     */
    send: (session, body) => transaction(pool, async db => {
      const ctx = { accountId: session.accountId, deviceId: session.deviceId,
        recipientAccountId: v.uuid(body.recipientAccountId, 'recipient_account_id') };
      if (ctx.recipientAccountId === ctx.accountId) throw new HttpError(400, 'invalid_recipient');
      const items = v.list(body.signals, 'signals', 1, MAX_FANOUT).map(item => checkSignal(item, ctx));
      const devices = items.map(item => item.recipientDevice);
      if (new Set(devices).size !== items.length || devices.includes(ctx.deviceId)) throw new HttpError(400, 'invalid_signals');
      if (!limiter.take(`pair:${ctx.accountId}:${ctx.recipientAccountId}`, PAIR_PER_MINUTE)) {
        throw new HttpError(429, 'rate_limited');
      }
      const { rows } = await db.query(`SELECT id, account_id FROM whispr_app.devices
        WHERE id = ANY($1::uuid[]) AND status = 'active' ORDER BY id FOR SHARE`, [devices]);
      const accountOf = new Map(rows.map(row => [row.id, row.account_id]));
      if (!items.every(item => accountOf.get(item.recipientDevice) === item.recipientAccount)) {
        throw new HttpError(409, 'device_list_stale');
      }
      const { rows: [{ full }] } = await db.query(`SELECT coalesce(max(n), 0) >= $2 AS full FROM (
          SELECT count(*) AS n FROM whispr_app.call_signals WHERE recipient_device_id = ANY($1::uuid[])
            AND created_at > now() - interval '${SIGNAL_TTL}' GROUP BY recipient_device_id) pending`,
      [devices, MAX_PENDING_PER_DEVICE]);
      if (full) throw new HttpError(429, 'recipient_flooded');
      await db.query(`INSERT INTO whispr_app.call_signals (recipient_device_id, sender_device_id, payload)
        SELECT d, $1, p FROM unnest($2::uuid[], $3::text[]) AS t(d, p)`,
      [ctx.deviceId, devices, items.map(item => item.payload)]);
      await notify(db, NOTIFY_MAILBOX, devices, 'signal');
      return { status: 202, body: { accepted: items.length } };
    }),

    /**
     * This device's waiting signals, oldest first, each with its `seq`. They stay until acknowledged
     * (ack), so a device that fails half-way loses nothing; stale ones are never returned.
     */
    async fetch(session) {
      const { rows } = await pool.query(`SELECT seq::text, payload FROM whispr_app.call_signals
        WHERE recipient_device_id = $1 AND created_at > now() - interval '${SIGNAL_TTL}'
        ORDER BY seq LIMIT ${MAX_FETCH + 1}`, [session.deviceId]);
      const page = rows.slice(0, MAX_FETCH);
      return { signals: page.map(row => ({ seq: row.seq, envelope: JSON.parse(row.payload) })), more: rows.length > MAX_FETCH };
    },

    /** Removes this device's signals up to and including `upTo` (a seq from fetch). */
    async ack(session, body) {
      const upTo = String(v.object(body, 'ack').upTo ?? '');
      if (!/^\d{1,18}$/.test(upTo)) throw new HttpError(400, 'invalid_ack');
      const { rowCount } = await pool.query(`DELETE FROM whispr_app.call_signals
        WHERE recipient_device_id = $1 AND seq <= $2::bigint`, [session.deviceId, upTo]);
      return { acknowledged: rowCount };
    },
  };
}
