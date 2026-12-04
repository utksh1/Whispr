import assert from 'node:assert/strict';
import { spawn, execFile as cbExec } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { databaseConfig } from '../src/config.js';

const exec = promisify(cbExec);
const here = new URL('../', import.meta.url);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('disposable Postgres: process health, repeat and concurrent migrations, role separation and shutdown',
  { timeout: 30_000 }, async t => {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = String(listener.address().port);
    await new Promise(resolve => listener.close(resolve));
    const env = { ...process.env, HOST: '127.0.0.1', PORT: port };
    const runtime = new pg.Client(databaseConfig(env, 'runtime'));
    await runtime.connect();
    t.after(() => runtime.end());
    assert.equal((await runtime.query("SELECT to_regclass('whispr_meta.schema_migrations') AS table_name")).rows[0].table_name, null,
      'test requires an empty disposable database');
    const api = spawn(process.execPath, ['src/server.js'], { cwd: here, env, stdio: 'ignore' });
    const stopped = once(api, 'exit');
    t.after(() => { if (api.exitCode === null) api.kill('SIGKILL'); });
    const request = route => fetch('http://127.0.0.1:' + port + route, { signal: AbortSignal.timeout(2500) });
    let live;
    for (let i = 0; i < 40; i++) {
      live = await request('/livez').catch(() => null);
      if (live?.ok) break;
      await delay(100);
    }
    assert.equal(live?.status, 200);
    assert.equal((await request('/readyz')).status, 503);
    const migrate = () => exec(process.execPath, ['src/migrate.js'], { cwd: here, env });
    await Promise.all([migrate(), migrate()]);
    await migrate();
    assert.equal((await request('/readyz')).status, 200);
    assert.equal((await request('/api/demo')).status, 404);
    assert.equal((await runtime.query('SELECT count(*)::int AS n FROM whispr_meta.schema_migrations')).rows[0].n, 1);
    await assert.rejects(runtime.query('CREATE TABLE whispr_app.runtime_must_not_own_schema (id int)'), { code: '42501' });
    await assert.rejects(runtime.query('DELETE FROM whispr_meta.schema_migrations'), { code: '42501' });
    const admin = new pg.Client(databaseConfig(env, 'migration'));
    await admin.connect();
    t.after(() => admin.end());
    await admin.query('REVOKE USAGE ON SCHEMA whispr_app FROM whispr_runtime');
    assert.equal((await request('/readyz')).status, 503);
    assert.equal((await request('/livez')).status, 200);
    await admin.query('GRANT USAGE ON SCHEMA whispr_app TO whispr_runtime');
    assert.equal((await request('/readyz')).status, 200);

    const { rows: [saved] } = await admin.query('SELECT checksum FROM whispr_meta.schema_migrations');
    await admin.query("UPDATE whispr_meta.schema_migrations SET checksum = 'drift'");
    assert.equal((await request('/readyz')).status, 503);
    await assert.rejects(migrate());
    await admin.query('UPDATE whispr_meta.schema_migrations SET checksum = $1', [saved.checksum]);
    assert.equal((await request('/readyz')).status, 200);

    // The disposable fixture has no application data; leave the ledger intact.
    await admin.query('DROP SCHEMA whispr_app');
    assert.equal((await request('/readyz')).status, 503);
    assert.equal((await request('/livez')).status, 200);
    api.kill('SIGTERM');
    assert.deepEqual(await stopped, [0, null]);
  });
