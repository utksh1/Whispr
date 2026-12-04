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

export function checkHistory(rows, expected, allowPrefix = false) {
  if (rows.length > expected.length || (!allowPrefix && rows.length !== expected.length) ||
      rows.some((row, i) => ['version', 'name', 'checksum'].some(key => row[key] !== expected[i][key]))) {
    throw new Error('Database migration history does not match this release');
  }
}
