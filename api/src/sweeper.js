import { revokeDevices } from './devices.js';
import { SIGNAL_TTL } from './calls.js';
import { transaction } from './db.js';
import { sweepMedia } from './media.js';

export const SWEEP_INTERVAL_MS = 30_000;
const BATCH = 1000;
const STALE_DEVICE_BATCH = 100;
const TERMINAL_RETENTION = '7 days';
const PENDING_DEVICE_TTL = '24 hours';
const PAIRING_TTL = '1 hour';
const HISTORY_TTL = '7 days';
/** A transfer still missing parts after this long was abandoned by its sender. */
const HISTORY_INCOMPLETE_TTL = '24 hours';

/**
 * Bounded, idempotent cleanup batches. SKIP LOCKED lets every replica run the sweeper
 * concurrently without double work or blocking live traffic.
 */
export async function sweepOnce(pool) {
  const { rows: [expired] } = await pool.query(`WITH due AS (
      SELECT message_id, recipient_device_id FROM whispr_app.deliveries
      WHERE state = 'pending' AND expires_at <= now() ORDER BY expires_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
    ), marked AS (
      UPDATE whispr_app.deliveries d SET state = 'expired', terminal_at = now(), push_at = NULL FROM due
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
  await pool.query(`DELETE FROM whispr_app.call_signals WHERE created_at < now() - interval '${SIGNAL_TTL}'`);
  // No row lock: the runtime role may not UPDATE history parts, and two replicas deleting the same rows is harmless.
  const { rowCount: history } = await pool.query(`DELETE FROM whispr_app.history_parts
    WHERE (target_device_id, transfer_id, part_index) IN (
      SELECT target_device_id, transfer_id, part_index FROM whispr_app.history_parts
      WHERE created_at < now() - interval '${HISTORY_TTL}' LIMIT ${BATCH})`);
  const { rowCount: abandoned } = await pool.query(`DELETE FROM whispr_app.history_parts p USING (
      SELECT target_device_id, transfer_id FROM whispr_app.history_parts GROUP BY 1, 2, part_count
      HAVING count(*) < part_count AND max(created_at) < now() - interval '${HISTORY_INCOMPLETE_TTL}' LIMIT 100) stale
    WHERE p.target_device_id = stale.target_device_id AND p.transfer_id = stale.transfer_id`);
  const stale = await transaction(pool, async db => {
    const { rows } = await db.query(`SELECT id FROM whispr_app.devices WHERE status = 'pending'
      AND created_at < now() - interval '${PENDING_DEVICE_TTL}' LIMIT ${STALE_DEVICE_BATCH} FOR UPDATE SKIP LOCKED`);
    await revokeDevices(db, rows.map(row => row.id));
    return rows.length;
  });
  return { expired: expired.n, terminal, sessions, history: history + abandoned, stalePendingDevices: stale };
}

/** True when a pass hit one of its batch limits, so more work is probably waiting. */
const hitLimit = result => result.expired >= BATCH || result.terminal >= BATCH || result.sessions >= BATCH ||
  result.history >= BATCH || result.stalePendingDevices >= STALE_DEVICE_BATCH;

/**
 * Repeats bounded passes while they come back full, within `budgetMs`. For hosts that sweep rarely
 * (a daily scheduled request on serverless): one pass would leave any backlog beyond a batch to grow.
 * Returns the summed counts and whether it stopped with work left.
 */
export async function drainSweep(pool, { budgetMs, sweep = sweepOnce, now = Date.now } = {}) {
  const deadline = now() + budgetMs;
  const total = { expired: 0, terminal: 0, sessions: 0, history: 0, stalePendingDevices: 0, passes: 0 };
  for (;;) {
    const result = await sweep(pool);
    for (const key of Object.keys(result)) total[key] += result[key];
    total.passes += 1;
    if (!hitLimit(result)) return { ...total, backlog: false };
    if (now() >= deadline) return { ...total, backlog: true };
  }
}

export function startSweeper(pool, log, { storage = null, intervalMs = SWEEP_INTERVAL_MS } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await sweepOnce(pool);
      if (Object.values(result).some(Boolean)) log.info('sweep', result);
      // Separate from the database sweep: a storage outage must not hide its counts or stop it.
      const media = await sweepMedia(pool, storage).catch(() => ({ deleted: 0, failed: -1 }));
      if (media.deleted) log.info('media_sweep', { deleted: media.deleted });
      if (media.failed) log.warn('media_sweep_failed', { objects: media.failed });
    } catch (error) {
      log.warn('sweep_failed', { code: /^[A-Z0-9]{5}$/.test(error?.code ?? '') ? error.code : 'internal' });
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
