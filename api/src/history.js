import { NOTIFY_MAILBOX, notifyDevices, transaction } from './db.js';
import { HttpError } from './http-kit.js';
import * as v from './validate.js';

/** Parts per transfer, and serialized bytes per part: at most 48 MiB of ciphertext per transfer. */
export const MAX_PARTS = 256;
export const MAX_PART_BYTES = 192 * 1024;
/** Transfers waiting for one device at a time; more is refused until the device merges some. */
const MAX_OPEN_TRANSFERS = 3;
const MAX_PAGE = 16;

/** Checks one signed part against the authenticated sender and the addressed device. */
function checkPart(body, ctx) {
  const part = v.object(body, 'history_part');
  const header = v.object(part.header, 'history_header');
  const count = v.int(header.count, 'history_count', 1, MAX_PARTS);
  const index = v.int(header.index, 'history_index', 0, count - 1);
  const transfer = v.uuid(header.transfer, 'history_transfer');
  v.int(header.prekeyId, 'history_prekey_id', 1, 2 ** 31 - 1);
  const expected = { t: 'whispr.history.v1', v: 1, account: ctx.accountId, device: ctx.targetId, sender: ctx.deviceId };
  for (const [key, value] of Object.entries(expected)) {
    if (header[key] !== value) throw new HttpError(400, 'history_header_mismatch');
  }
  if (Object.keys(header).length !== 9 || Object.keys(part).length !== 4) throw new HttpError(400, 'invalid_history_part');
  v.b64u(part.enc, 'history_enc', 87);
  v.b64u(part.ct, 'history_ct');
  v.signature(part.sig, 'history_sig');
  const payload = JSON.stringify(part);
  if (Buffer.byteLength(payload) > MAX_PART_BYTES) throw new HttpError(413, 'history_part_too_large');
  return { transfer, index, count, payload };
}

export function historyService(pool) {
  return {
    /** Stores one part for another active device of the same account. Retries are idempotent. */
    upload: (session, targetId, body) => transaction(pool, async db => {
      if (targetId === session.deviceId) throw new HttpError(400, 'invalid_history_target');
      const part = checkPart(body, { accountId: session.accountId, deviceId: session.deviceId, targetId });
      // Locking the target row serializes uploads to one device, so the open-transfer cap holds. NO KEY UPDATE
      // does not conflict with the KEY SHARE locks the parts' foreign keys take, so A→B and B→A cannot deadlock.
      const { rowCount } = await db.query(`SELECT 1 FROM whispr_app.devices
        WHERE id = $1 AND account_id = $2 AND status = 'active' FOR NO KEY UPDATE`, [targetId, session.accountId]);
      if (!rowCount) throw new HttpError(404, 'device_not_found');
      // A new transfer from this sender supersedes its earlier ones to the same device (e.g. an abandoned copy).
      await db.query(`DELETE FROM whispr_app.history_parts
        WHERE target_device_id = $1 AND sender_device_id = $2 AND transfer_id <> $3`,
      [targetId, session.deviceId, part.transfer]);
      const { rows: open } = await db.query(`SELECT transfer_id AS transfer, sender_device_id AS sender,
          part_count AS count, count(*)::int AS received
        FROM whispr_app.history_parts WHERE target_device_id = $1 GROUP BY 1, 2, 3`, [targetId]);
      const existing = open.find(row => row.transfer === part.transfer);
      if (existing && (existing.sender !== session.deviceId || existing.count !== part.count)) {
        throw new HttpError(409, 'history_transfer_conflict');
      }
      if (!existing && open.length >= MAX_OPEN_TRANSFERS) throw new HttpError(429, 'history_target_busy');
      const inserted = await db.query(`INSERT INTO whispr_app.history_parts
          (target_device_id, transfer_id, part_index, part_count, sender_device_id, payload)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [targetId, part.transfer, part.index, part.count, session.deviceId, part.payload]);
      const received = (existing?.received ?? 0) + inserted.rowCount;
      if (inserted.rowCount && received === part.count) {
        await notifyDevices(db, NOTIFY_MAILBOX, [targetId], 'history');
      }
      return { status: 202, body: { received, count: part.count } };
    }),

    /** Transfers waiting for this device, oldest first. */
    async list(session) {
      const { rows } = await pool.query(`SELECT transfer_id AS transfer, sender_device_id AS "senderDevice",
          part_count AS count, count(*)::int AS received
        FROM whispr_app.history_parts WHERE target_device_id = $1
        GROUP BY 1, 2, 3 ORDER BY min(created_at), 1`, [session.deviceId]);
      return { transfers: rows };
    },

    async parts(session, transfer, query) {
      v.uuid(transfer, 'history_transfer');
      const after = query.get('after') ?? '-1';
      if (!/^(-1|\d{1,3})$/.test(after)) throw new HttpError(400, 'invalid_cursor');
      const { rows } = await pool.query(`SELECT part_index AS index, payload FROM whispr_app.history_parts
        WHERE target_device_id = $1 AND transfer_id = $2 AND part_index > $3 ORDER BY part_index LIMIT $4`,
      [session.deviceId, transfer, Number(after), MAX_PAGE + 1]);
      const page = rows.slice(0, MAX_PAGE);
      return { parts: page.map(row => ({ index: row.index, part: JSON.parse(row.payload) })), more: rows.length > MAX_PAGE };
    },

    async discard(session, transfer) {
      v.uuid(transfer, 'history_transfer');
      await pool.query('DELETE FROM whispr_app.history_parts WHERE target_device_id = $1 AND transfer_id = $2',
        [session.deviceId, transfer]);
    },
  };
}
