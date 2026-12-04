import pg from 'pg';
import { databaseConfig } from './config.js';
import { migrations, readHistory, checkHistory } from './schema.js';

let client;
let transaction = false;
try {
  const expected = await migrations();
  client = new pg.Client(databaseConfig(process.env, 'migration'));
  await client.connect();
  await client.query('BEGIN');
  transaction = true;
  await client.query("SET LOCAL lock_timeout = '15s'");
  await client.query("SET LOCAL statement_timeout = '60s'");
  await client.query('SELECT pg_advisory_xact_lock(923041, 1)');
  await client.query(`CREATE TABLE IF NOT EXISTS whispr_meta.schema_migrations (
    version text PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const { rows } = await client.query(readHistory);
  checkHistory(rows, expected, true);
  for (const item of expected.slice(rows.length)) {
    await client.query(item.sql);
    await client.query(
      'INSERT INTO whispr_meta.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
      [item.version, item.name, item.checksum],
    );
  }
  await client.query('COMMIT');
  transaction = false;
  console.log('Schema current: ' + expected.at(-1).version);
} catch (error) {
  if (transaction) await client.query('ROLLBACK').catch(() => {});
  // SQLSTATE is useful for operators. Do not print credentials or driver errors.
  console.error('Migration failed' + (/^[A-Z0-9]{5}$/.test(error.code ?? '') ? ' (' + error.code + ')' : ''));
  process.exitCode = 1;
} finally {
  if (client) await client.end().catch(() => {});
}
