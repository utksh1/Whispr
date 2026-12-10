import { HttpError } from './http-kit.js';
import * as v from './validate.js';

const DIRECTORY_LIMIT = 20;

export function profileService(pool) {
  async function profileOf(accountId) {
    const { rows: [row] } = await pool.query(`SELECT account_id AS "accountId", handle, display_name AS "displayName",
      identity_key AS "identityKey", identity_version AS "identityVersion"
      FROM whispr_app.profiles WHERE account_id = $1`, [accountId]);
    return row ?? null;
  }

  return {
    async me(session) {
      const profile = await profileOf(session.accountId);
      return {
        account: { id: session.accountId },
        profile,
        device: session.deviceId ? { id: session.deviceId, status: session.deviceStatus } : null,
      };
    },

    async saveProfile(session, body) {
      const handle = v.text(body.handle, 'handle', 3, 32).toLowerCase();
      if (!v.HANDLE.test(handle)) throw new HttpError(400, 'invalid_handle');
      const displayName = v.text(body.displayName, 'display_name', 1, 64);
      try {
        await pool.query(`INSERT INTO whispr_app.profiles (account_id, handle, display_name) VALUES ($1, $2, $3)
          ON CONFLICT (account_id) DO UPDATE SET handle = EXCLUDED.handle,
            display_name = EXCLUDED.display_name, updated_at = now()`, [session.accountId, handle, displayName]);
      } catch (error) {
        if (error.code === '23505') throw new HttpError(409, 'handle_taken');
        throw error;
      }
      return { profile: await profileOf(session.accountId) };
    },

    async search(session, query) {
      const prefix = (query.get('q') ?? '').trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,32}$/.test(prefix)) return { results: [] };
      const pattern = prefix.replace(/[_%\\]/g, '\\$&') + '%';
      const { rows } = await pool.query(`SELECT account_id AS "accountId", handle, display_name AS "displayName"
        FROM whispr_app.profiles WHERE handle LIKE $1 AND identity_key IS NOT NULL AND account_id <> $2
        ORDER BY handle LIMIT $3`, [pattern, session.accountId, DIRECTORY_LIMIT]);
      return { results: rows };
    },

    /** The key directory: identity key plus every active device's certificate and signed prekey. */
    async keys(accountId) {
      const id = v.uuid(accountId, 'account_id');
      const profile = await profileOf(id);
      if (!profile?.identityKey) throw new HttpError(404, 'account_not_found');
      const { rows } = await pool.query(`SELECT id, signing_key AS "signingKey", certificate,
          certified_at::float8 AS "certifiedAt", prekey_id AS "prekeyId", prekey, prekey_revision AS "revision",
          prekey_expires_at::float8 AS "expiresAt", prekey_signature AS "prekeySignature"
        FROM whispr_app.devices WHERE account_id = $1 AND status = 'active' ORDER BY id`, [id]);
      return { ...profile, devices: rows };
    },
  };
}
