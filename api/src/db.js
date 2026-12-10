/** Runs `fn(client)` inside a transaction; rolls back and rethrows on any error. */
export async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export const NOTIFY_MAILBOX = 'whispr_mailbox';
export const NOTIFY_DEVICE = 'whispr_device';

/** Queues NOTIFY hints; Postgres delivers them only if the surrounding transaction commits. */
export function notifyDevices(db, channel, deviceIds, kind) {
  if (!deviceIds.length) return Promise.resolve();
  return db.query('SELECT pg_notify($1, d::text || $3) FROM unnest($2::uuid[]) AS d',
    [channel, deviceIds, ':' + kind]);
}
