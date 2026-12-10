import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export async function migrations(directory = new URL('../migrations/', import.meta.url)) {
  const filenames = (await readdir(directory)).sort();
  if (!filenames.length || filenames.some(name => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name))) {
    throw new Error('Invalid migration manifest');
  }
  const list = await Promise.all(filenames.map(async filename => {
    const sql = await readFile(new URL(filename, directory), 'utf8');
    return { version: filename.slice(0, 4), name: filename, sql,
      checksum: createHash('sha256').update(sql).digest('hex') };
  }));
  if (list.some((entry, i) => Number(entry.version) !== i + 1)) {
    throw new Error('Migrations must have consecutive unique versions');
  }
  return list;
}

export const readHistory =
  'SELECT version, name, checksum FROM whispr_meta.schema_migrations ORDER BY version';

// Every runtime privilege the API needs. Readiness fails if any one is missing, so a
// mis-granted deployment never takes traffic. Column privileges use "table.column".
export const REQUIRED_GRANTS = [
  ['accounts', 'SELECT'], ['accounts', 'INSERT'],
  ['auth_flows', 'SELECT'], ['auth_flows', 'INSERT'], ['auth_flows', 'DELETE'],
  ['sessions', 'SELECT'], ['sessions', 'INSERT'], ['sessions', 'DELETE'],
  ['sessions.revoked_at', 'UPDATE'], ['sessions.device_id', 'UPDATE'], ['sessions.challenge', 'UPDATE'],
  ['profiles', 'SELECT'], ['profiles', 'INSERT'], ['profiles.handle', 'UPDATE'], ['profiles.identity_key', 'UPDATE'],
  ['devices', 'SELECT'], ['devices', 'INSERT'], ['devices.status', 'UPDATE'], ['devices.prekey', 'UPDATE'],
  ['device_pairings', 'SELECT'], ['device_pairings', 'INSERT'], ['device_pairings', 'DELETE'],
  ['deliveries', 'SELECT'], ['deliveries', 'INSERT'], ['deliveries', 'DELETE'], ['deliveries.state', 'UPDATE'],
  ['pending_envelopes', 'SELECT'], ['pending_envelopes', 'INSERT'], ['pending_envelopes', 'DELETE'],
  ['deliveries.push_at', 'UPDATE'],
  ['push_subscriptions', 'SELECT'], ['push_subscriptions', 'INSERT'], ['push_subscriptions', 'DELETE'],
  ['push_subscriptions.endpoint', 'UPDATE'],
  ['history_parts', 'SELECT'], ['history_parts', 'INSERT'], ['history_parts', 'DELETE'],
  ['media_objects', 'SELECT'], ['media_objects', 'INSERT'], ['media_objects', 'DELETE'],
  ['media_objects.completed_at', 'UPDATE'], ['media_objects.expires_at', 'UPDATE'],
  ['call_signals', 'SELECT'], ['call_signals', 'INSERT'], ['call_signals', 'DELETE'],
];

function grantCheck([target, privilege]) {
  const [table, column] = target.split('.');
  const relation = `pg_catalog.to_regclass('whispr_app.${table}')`;
  return column
    ? `COALESCE(pg_catalog.has_column_privilege(${relation}, '${column}', '${privilege}'), false)`
    : `COALESCE(pg_catalog.has_table_privilege(${relation}, '${privilege}'), false)`;
}

// Read the schema grant, runtime privileges and migration history in one PostgreSQL snapshot.
export const readReadiness = `
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace
    WHERE nspname = 'whispr_app'
      AND pg_catalog.has_schema_privilege(oid, 'USAGE')
  ) AS schema_usable,
  (${REQUIRED_GRANTS.map(grantCheck).join('\n    AND ')}) AS grants_usable,
  COALESCE((
    SELECT json_agg(history ORDER BY history.version) FROM (${readHistory}) AS history
  ), '[]'::json) AS history
`;

export function checkHistory(rows, expected, allowPrefix = false) {
  if (rows.length > expected.length || (!allowPrefix && rows.length !== expected.length) ||
      rows.some((row, i) => ['version', 'name', 'checksum'].some(key => row[key] !== expected[i][key]))) {
    throw new Error('Database migration history does not match this release');
  }
}
