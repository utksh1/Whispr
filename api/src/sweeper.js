import { revokeDevices } from './devices.js';
import { transaction } from './db.js';

export const SWEEP_INTERVAL_MS = 30_000;
const BATCH = 1000;
const TERMINAL_RETENTION = '7 days';
const PENDING_DEVICE_TTL = '24 hours';
const PAIRING_TTL = '1 hour';

/**
 * Bounded, idempotent cleanup batches. SKIP LOCKED lets every replica run the sweeper
 * concurrently without double work or blocking live traffic.
 */
export async function sweepOnce(pool) {
  const { rows: [expired] } = await pool.query(`WITH due AS (
      SELECT message_id, recipient_device_id FROM whispr_app.deliveries
      WHERE state = 'pending' AND expires_at <= now() ORDER BY expires_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
    ), marked AS (
      UPDATE whispr_app.deliveries d SET state = 'expired', terminal_at = now() FROM due
      WHERE d.message_id = due.message_id AND d.recipient_device_id = due.recipient_device_id RETURNING 1
    ), purged AS (
      DELETE FROM whispr_app.pending_envelopes e USING due
      WHERE e.message_id = due.message_id AND e.recipient_device_id = due.recipient_device_id RETURNING 1
    ) SELECT (SELECT count(*) FROM marked)::int AS n`);
  const { rowCount: terminal } = await pool.query(`DELETE FROM whispr_app.deliveries WHERE ctid IN (
      SELECT ctid FROM whispr_app.deliveries WHERE state <> 'pending'
        AND terminal_at < now() - interval '${TERMINAL_RETENTION}' LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)`);
  const { rowCount: sessions } = await pool.query(`DELETE FROM whispr_app.sessions WHERE token_hash IN (
      SELECT token_hash FROM whispr_app.sessions WHERE expires_at <= now()
        OR revoked_at < now() - interval '1 day' LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)`);
  await pool.query(`DELETE FROM whispr_app.auth_flows WHERE expires_at <= now()`);
  await pool.query(`DELETE FROM whispr_app.device_pairings WHERE created_at < now() - interval '${PAIRING_TTL}'`);
  const stale = await transaction(pool, async db => {
    const { rows } = await db.query(`SELECT id FROM whispr_app.devices WHERE status = 'pending'
      AND created_at < now() - interval '${PENDING_DEVICE_TTL}' LIMIT 100 FOR UPDATE SKIP LOCKED`);
    await revokeDevices(db, rows.map(row => row.id));
    return rows.length;
  });
  return { expired: expired.n, terminal, sessions, stalePendingDevices: stale };
}

export function startSweeper(pool, log, intervalMs = SWEEP_INTERVAL_MS) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await sweepOnce(pool);
      if (Object.values(result).some(Boolean)) log.info('sweep', result);
    } catch (error) {
      log.warn('sweep_failed', { code: /^[A-Z0-9]{5}$/.test(error?.code ?? '') ? error.code : 'internal' });
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
