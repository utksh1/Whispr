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

// Read the schema grant and migration history in one PostgreSQL snapshot.
export const readReadiness = `
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace
    WHERE nspname = 'whispr_app'
      AND pg_catalog.has_schema_privilege(oid, 'USAGE')
  ) AS schema_usable,
  NOT EXISTS (
    SELECT 1 FROM (VALUES
      ('whispr_app.accounts', 'SELECT'),
      ('whispr_app.accounts', 'INSERT'),
      ('whispr_app.auth_flows', 'SELECT'),
      ('whispr_app.auth_flows', 'INSERT'),
      ('whispr_app.auth_flows', 'DELETE'),
      ('whispr_app.sessions', 'SELECT'),
      ('whispr_app.sessions', 'INSERT'),
      ('whispr_app.sessions', 'DELETE')
    ) AS required(table_name, privilege_name)
    WHERE NOT COALESCE(pg_catalog.has_table_privilege(
      pg_catalog.to_regclass(required.table_name), required.privilege_name
    ), false)
  )
    AND COALESCE(pg_catalog.has_column_privilege(
      pg_catalog.to_regclass('whispr_app.sessions'), 'revoked_at', 'UPDATE'
    ), false) AS auth_tables_usable,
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
