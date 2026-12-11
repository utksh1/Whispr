import { NOTIFY_MAILBOX, hintSender, transaction } from './db.js';
import { HttpError } from './http-kit.js';
import { PUSH_DELAY_SECONDS } from './push.js';
import * as v from './validate.js';

export const MAILBOX_TTL_SECONDS = 14 * 86400;
export const MAX_ENVELOPE_BYTES = 48 * 1024;
const MAX_FANOUT = 2 * 10;
const MAX_FETCH = 100;
const MAX_IDS = 100;

/** Validates one signed envelope and checks its header against the authenticated sender and request. */
function checkEnvelope(item, ctx) {
  v.object(item, 'envelope');
  const recipientDevice = v.uuid(item.recipientDeviceId, 'recipient_device_id');
  const envelope = v.object(item.envelope, 'envelope');
  const header = v.object(envelope.header, 'envelope_header');
  const expected = {
    t: 'whispr.envelope.v1', v: 1, message: ctx.messageId, senderAccount: ctx.accountId,
    senderDevice: ctx.deviceId, recipientDevice, peerAccount: ctx.recipientAccountId,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (header[key] !== value) throw new HttpError(400, 'envelope_header_mismatch');
  }
  if (![ctx.recipientAccountId, ctx.accountId].includes(header.recipientAccount)) {
    throw new HttpError(400, 'envelope_header_mismatch');
  }
  v.int(header.prekeyId, 'envelope_prekey_id', 1, 2 ** 31 - 1);
  v.int(header.sentAt, 'envelope_sent_at', 0, Number.MAX_SAFE_INTEGER);
  if (Object.keys(header).length !== 10 || Object.keys(envelope).length !== 4) {
    throw new HttpError(400, 'invalid_envelope');
  }
  v.b64u(envelope.enc, 'envelope_enc', 87);
  v.b64u(envelope.ct, 'envelope_ct');
  v.signature(envelope.sig, 'envelope_sig');
  const payload = JSON.stringify(envelope);
  if (Buffer.byteLength(payload) > MAX_ENVELOPE_BYTES) throw new HttpError(413, 'envelope_too_large');
  return { recipientDevice, recipientAccount: header.recipientAccount, payload };
}

async function assertExactFanout(db, ctx, items) {
  // FOR SHARE serializes against concurrent revocation/approval of any addressed device.
  const { rows } = await db.query(`SELECT id, account_id FROM whispr_app.devices
    WHERE account_id = ANY($1::uuid[]) AND status = 'active' ORDER BY id FOR SHARE`,
  [[ctx.recipientAccountId, ctx.accountId]]);
  const expected = rows.filter(row => row.id !== ctx.deviceId);
  const byDevice = new Map(expected.map(row => [row.id, row.account_id]));
  const exact = items.length === expected.length &&
    items.every(item => byDevice.get(item.recipientDevice) === item.recipientAccount);
  if (exact && expected.some(row => row.account_id === ctx.recipientAccountId)) return;
  const devices = {};
  for (const row of expected) (devices[row.account_id] ??= []).push(row.id);
  throw new HttpError(409, 'device_list_stale', { devices });
}

/**
 * `push`: whether Web Push is configured; deliveries to peer devices then get a due time for a push.
 * `hints`: whether a realtime server LISTENs for NOTIFY hints (false when clients poll).
 */
export function mailboxService(pool, { push = false, hints = true } = {}) {
  const notify = hintSender(hints);
  return {
    enqueue: (session, body) => transaction(pool, async db => {
      const ctx = {
        accountId: session.accountId, deviceId: session.deviceId,
        messageId: v.uuid(body.messageId, 'message_id'),
        recipientAccountId: v.uuid(body.recipientAccountId, 'recipient_account_id'),
      };
      if (ctx.recipientAccountId === ctx.accountId) throw new HttpError(400, 'invalid_recipient');
      const items = v.list(body.envelopes, 'envelopes', 1, MAX_FANOUT).map(item => checkEnvelope(item, ctx));
      if (new Set(items.map(item => item.recipientDevice)).size !== items.length) {
        throw new HttpError(400, 'invalid_envelopes');
      }
      await assertExactFanout(db, ctx, items);
      return insertEnvelopes(db, ctx, items, { push, notify });
    }),

    async fetch(session, query) {
      const after = query.get('after') ?? '0';
      if (!/^\d{1,18}$/.test(after)) throw new HttpError(400, 'invalid_cursor');
      const limit = Math.min(Number(query.get('limit') ?? 50) || 50, MAX_FETCH);
      // One round-trip: the page, plus (on the first page) whether a complete history transfer waits, so
      // idle devices need no extra request. The outer row always exists, so `history` survives an empty page.
      const first = after === '0';
      const { rows: joined } = await pool.query(`SELECT h.ready AS history,
          p.seq::text AS seq, p.message_id AS "messageId", p.payload
        FROM (SELECT CASE WHEN $4 THEN EXISTS (
            SELECT 1 FROM whispr_app.history_parts WHERE target_device_id = $1
            GROUP BY transfer_id, part_count HAVING count(*) = part_count) END AS ready) h
        LEFT JOIN LATERAL (SELECT seq, message_id, payload FROM whispr_app.pending_envelopes
          WHERE recipient_device_id = $1 AND seq > $2 ORDER BY seq LIMIT $3) p ON true
        ORDER BY p.seq`, [session.deviceId, after, limit + 1, first]);
      const rows = joined.filter(row => row.seq !== null);
      const page = rows.slice(0, limit);
      const history = first ? joined[0].history : undefined;
      return {
        envelopes: page.map(row => ({ seq: row.seq, messageId: row.messageId, envelope: JSON.parse(row.payload) })),
        more: rows.length > limit,
        next: page.at(-1)?.seq ?? after,
        ...(history === undefined ? {} : { history }),
      };
    },

    ack: (session, body) => transaction(pool, async db => {
      const ids = v.uuidList(body.messageIds, 'message_ids', MAX_IDS);
      const { rows } = await db.query(`UPDATE whispr_app.deliveries
        SET state = 'delivered', terminal_at = now(), push_at = NULL
        WHERE recipient_device_id = $1 AND message_id = ANY($2::uuid[]) AND state = 'pending'
        RETURNING sender_device_id`, [session.deviceId, ids]);
      await db.query(`DELETE FROM whispr_app.pending_envelopes
        WHERE recipient_device_id = $1 AND message_id = ANY($2::uuid[])`, [session.deviceId, ids]);
      await notify(db, NOTIFY_MAILBOX, [...new Set(rows.map(row => row.sender_device_id))], 'receipt');
      return { acknowledged: rows.length };
    }),

    /** Per message: counts of the peer's devices by delivery state (own self-sync devices excluded). */
    async deliveries(session, body) {
      const ids = v.uuidList(body.messageIds, 'message_ids', MAX_IDS);
      const { rows } = await pool.query(`SELECT message_id AS id, state, count(*)::int AS n
        FROM whispr_app.deliveries WHERE sender_device_id = $1 AND message_id = ANY($2::uuid[])
          AND recipient_account_id <> $3
        GROUP BY message_id, state`, [session.deviceId, ids, session.accountId]);
      const result = {};
      for (const row of rows) (result[row.id] ??= { pending: 0, delivered: 0, expired: 0 })[row.state] = row.n;
      return { deliveries: result };
    },
  };
}

async function insertEnvelopes(db, ctx, items, { push, notify }) {
  const devices = items.map(item => item.recipientDevice);
  // Copies to the sender's own devices never trigger a push.
  const { rows: inserted } = await db.query(`INSERT INTO whispr_app.deliveries
      (message_id, recipient_device_id, sender_device_id, recipient_account_id, expires_at, push_at)
    SELECT $1, d, $2, a, now() + ($5 * interval '1 second'),
      CASE WHEN $6 AND a <> $7 THEN now() + ($8 * interval '1 second') END
    FROM unnest($3::uuid[], $4::uuid[]) AS t(d, a)
    ON CONFLICT (message_id, recipient_device_id) DO NOTHING RETURNING recipient_device_id AS id`,
  [ctx.messageId, ctx.deviceId, devices, items.map(item => item.recipientAccount), MAILBOX_TTL_SECONDS,
    push, ctx.accountId, PUSH_DELAY_SECONDS]);
  if (inserted.length < items.length) {
    const { rowCount } = await db.query(`SELECT 1 FROM whispr_app.deliveries
      WHERE message_id = $1 AND sender_device_id <> $2 LIMIT 1`, [ctx.messageId, ctx.deviceId]);
    if (rowCount) throw new HttpError(409, 'message_id_conflict');
  }
  const fresh = new Set(inserted.map(row => row.id));
  const rows = items.filter(item => fresh.has(item.recipientDevice));
  if (rows.length) {
    await db.query(`INSERT INTO whispr_app.pending_envelopes (recipient_device_id, message_id, payload)
      SELECT d, $1, p FROM unnest($2::uuid[], $3::text[]) AS t(d, p)`,
    [ctx.messageId, rows.map(item => item.recipientDevice), rows.map(item => item.payload)]);
  }
  await notify(db, NOTIFY_MAILBOX, rows.map(item => item.recipientDevice), 'mailbox');
  return { status: 202, body: { messageId: ctx.messageId, accepted: rows.length, duplicate: items.length - rows.length } };
}
