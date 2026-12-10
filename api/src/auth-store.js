import { createHash } from 'node:crypto';

export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const FLOW_SECONDS = 600;
export const SESSION_SECONDS = 604800;

export function authStore(pool) {
  const revoke = (db, token) => db.query(
    'UPDATE whispr_app.sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
    [tokenHash(token)],
  );
  return {
    async beginFlow(token, flow) {
      await pool.query(`WITH expired AS (
        SELECT token_hash FROM whispr_app.auth_flows
        WHERE expires_at <= now() ORDER BY expires_at LIMIT 100
      ) DELETE FROM whispr_app.auth_flows WHERE token_hash IN (SELECT token_hash FROM expired)`);
      await pool.query(`INSERT INTO whispr_app.auth_flows (token_hash, state, nonce, verifier, expires_at)
        VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 second'))`,
      [tokenHash(token), flow.state, flow.nonce, flow.verifier, FLOW_SECONDS]);
    },
    async takeFlow(token, state) {
      const { rows } = await pool.query(`DELETE FROM whispr_app.auth_flows
        WHERE token_hash = $1 AND state = $2 AND expires_at > now() RETURNING state, nonce, verifier`,
      [tokenHash(token), state]);
      return rows[0];
    },
    async createSession(identity, token, oldToken) {
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        const key = [identity.issuer, identity.subject];
        await db.query(`INSERT INTO whispr_app.accounts (issuer, subject) VALUES ($1, $2)
          ON CONFLICT (issuer, subject) DO NOTHING`, key);
        const { rows: [{ id }] } = await db.query(
          'SELECT id FROM whispr_app.accounts WHERE issuer = $1 AND subject = $2', key);
        if (oldToken) await revoke(db, oldToken);
        await db.query(`WITH expired AS (
          SELECT token_hash FROM whispr_app.sessions
          WHERE expires_at <= now() ORDER BY expires_at LIMIT 100
        ) DELETE FROM whispr_app.sessions WHERE token_hash IN (SELECT token_hash FROM expired)`);
        await db.query(`INSERT INTO whispr_app.sessions (token_hash, account_id, expires_at)
          VALUES ($1, $2, now() + ($3 * interval '1 second'))`, [tokenHash(token), id, SESSION_SECONDS]);
        await db.query('COMMIT');
        return { id };
      } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        db.release();
      }
    },
    /** Resolves a live session with its bound device, or null. Never exposes the raw token. */
    async session(token) {
      if (!token) return null;
      const { rows: [row] } = await pool.query(`SELECT s.account_id, s.token_hash, s.device_id, d.status
        FROM whispr_app.sessions s LEFT JOIN whispr_app.devices d ON d.id = s.device_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [tokenHash(token)]);
      if (!row) return null;
      return { accountId: row.account_id, tokenHash: row.token_hash,
        deviceId: row.device_id, deviceStatus: row.status ?? null };
    },
    async validHashes(hashes) {
      const { rows } = await pool.query(`SELECT token_hash FROM whispr_app.sessions
        WHERE token_hash = ANY($1::text[]) AND revoked_at IS NULL AND expires_at > now()`, [hashes]);
      return new Set(rows.map(row => row.token_hash));
    },
    async revoke(token) {
      if (token) await revoke(pool, token);
    },
  };
}
