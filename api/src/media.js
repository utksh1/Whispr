import { randomUUID } from 'node:crypto';
import { transaction } from './db.js';
import { HttpError } from './http-kit.js';
import { MEDIA_CONTENT_TYPE } from './storage.js';
import * as v from './validate.js';

/** 25 MiB of plaintext, plus the 12-byte IV and 16-byte tag AES-GCM adds. Matches the column check. */
export const MAX_MEDIA_PLAINTEXT_BYTES = 25 * 1024 * 1024;
export const MAX_MEDIA_BYTES = MAX_MEDIA_PLAINTEXT_BYTES + 28;
/** Objects live as long as the mailbox keeps envelopes: recipients fetch and keep media locally. */
const MEDIA_TTL = '14 days';
/** An upload not completed within this long was abandoned. */
const PENDING_TTL = '1 hour';
const UPLOAD_URL_SECONDS = 15 * 60;
const DOWNLOAD_URL_SECONDS = 5 * 60;
/** Per account, per rolling 24 hours. */
const DAILY_BYTES = 1024 * 1024 * 1024;
const DAILY_OBJECTS = 500;
const SWEEP_BATCH = 50;

export const objectKey = id => `media/${id}`;
const disabled = () => new HttpError(503, 'media_disabled');

export function mediaService(pool, storage) {
  return {
    settings: () => ({ enabled: Boolean(storage), maxBytes: MAX_MEDIA_PLAINTEXT_BYTES }),

    /** Reserves an object and returns a URL the browser PUTs exactly `size` ciphertext bytes to. */
    async create(session, body) {
      if (!storage) throw disabled();
      const input = v.object(body, 'media');
      if (Object.keys(input).length !== 1) throw new HttpError(400, 'invalid_media');
      const size = v.int(input.size, 'media_size', 1, MAX_MEDIA_BYTES);
      const id = randomUUID();
      // The per-account advisory lock serializes reservations, so concurrent requests cannot overshoot the quota.
      const rowCount = await transaction(pool, async db => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('whispr-media:' || $1::text))", [session.accountId]);
        return (await db.query(`INSERT INTO whispr_app.media_objects
          (id, account_id, uploader_device_id, size, expires_at)
        SELECT $1, $2, $3, $4::integer, now() + interval '${MEDIA_TTL}'
        WHERE (SELECT count(*) < $5 AND coalesce(sum(size), 0) + $4::integer <= $6 FROM whispr_app.media_objects
               WHERE account_id = $2 AND created_at > now() - interval '24 hours')`,
        [id, session.accountId, session.deviceId, size, DAILY_OBJECTS, DAILY_BYTES])).rowCount;
      });
      if (!rowCount) throw new HttpError(429, 'media_quota_exceeded');
      return { status: 201, body: { id, upload: { method: 'PUT', url: storage.uploadUrl(objectKey(id), size, UPLOAD_URL_SECONDS),
        headers: { 'Content-Type': MEDIA_CONTENT_TYPE } } } };
    },

    /** Confirms the object arrived with the reserved size. Only the uploading device may complete it. */
    async complete(session, id) {
      if (!storage) throw disabled();
      v.uuid(id, 'media_id');
      const { rows: [row] } = await pool.query(`SELECT size, completed_at FROM whispr_app.media_objects
        WHERE id = $1 AND uploader_device_id = $2 AND expires_at > now()`, [id, session.deviceId]);
      if (!row) throw new HttpError(404, 'media_not_found');
      if (row.completed_at) return { id };
      let stored;
      try {
        stored = await storage.size(objectKey(id));
      } catch {
        throw new HttpError(503, 'media_storage_unavailable');
      }
      if (stored === null) throw new HttpError(409, 'media_not_uploaded');
      if (stored !== row.size) throw new HttpError(409, 'media_size_mismatch');
      // The 14 days start when the file is ready, as close as possible to when its message is sent.
      await pool.query(`UPDATE whispr_app.media_objects SET completed_at = now(), expires_at = now() + interval '${MEDIA_TTL}'
        WHERE id = $1 AND completed_at IS NULL`, [id]);
      return { id };
    },

    /**
     * A short-lived download URL. The object ID is an unguessable capability carried inside end-to-end
     * encrypted messages; the object itself is ciphertext under a key the server never sees.
     */
    async download(id) {
      if (!storage) throw disabled();
      v.uuid(id, 'media_id');
      const { rowCount } = await pool.query(`SELECT 1 FROM whispr_app.media_objects
        WHERE id = $1 AND completed_at IS NOT NULL AND expires_at > now()`, [id]);
      if (!rowCount) throw new HttpError(404, 'media_not_found');
      return { url: storage.downloadUrl(objectKey(id), DOWNLOAD_URL_SECONDS) };
    },
  };
}

/**
 * Deletes expired and abandoned objects, storage first, then their rows. Rows are locked with SKIP LOCKED
 * so replicas share the work. An object the store will not delete keeps its row for a later sweep without
 * holding back the rest of the batch. Returns { deleted, failed }.
 */
export function sweepMedia(pool, storage) {
  if (!storage) return Promise.resolve({ deleted: 0, failed: 0 });
  return transaction(pool, async db => {
    const { rows } = await db.query(`SELECT id FROM whispr_app.media_objects
      WHERE expires_at <= now() OR (completed_at IS NULL AND created_at < now() - interval '${PENDING_TTL}')
      ORDER BY created_at LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED`);
    const results = await Promise.allSettled(rows.map(row => storage.remove(objectKey(row.id))));
    const removed = rows.filter((_, i) => results[i].status === 'fulfilled').map(row => row.id);
    if (removed.length) await db.query('DELETE FROM whispr_app.media_objects WHERE id = ANY($1::uuid[])', [removed]);
    return { deleted: removed.length, failed: rows.length - removed.length };
  });
}
