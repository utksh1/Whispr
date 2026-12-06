import assert from 'node:assert/strict';
import { spawn, execFile as cbExec } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { databaseConfig } from '../src/config.js';
import { authStore, tokenHash } from '../src/auth-store.js';
import { migrations } from '../src/schema.js';

const exec = promisify(cbExec);
const here = new URL('../', import.meta.url);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('disposable Postgres: process health, repeat and concurrent migrations, role separation and shutdown',
  { timeout: 30_000 }, async t => {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = String(listener.address().port);
    await new Promise(resolve => listener.close(resolve));
    const env = { ...process.env, HOST: '127.0.0.1', PORT: port,
      GOOGLE_CLIENT_ID: 'mock-client', GOOGLE_CLIENT_SECRET: 'test-only-secret',
      WHISPR_WEB_ORIGIN: 'https://app.example.test', WHISPR_API_ORIGIN: 'https://api.example.test' };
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
    assert.equal((await request('/auth/session')).status, 401); // No external provider request.
    assert.equal((await runtime.query('SELECT count(*)::int AS n FROM whispr_meta.schema_migrations')).rows[0].n, (await migrations()).length);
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

    // Lose one grant at a time so an OR check cannot pass this regression.
    const requiredAuthGrants = [
      ['accounts', 'SELECT'],
      ['accounts', 'INSERT'],
      ['auth_flows', 'SELECT'],
      ['auth_flows', 'INSERT'],
      ['auth_flows', 'DELETE'],
      ['sessions', 'SELECT'],
      ['sessions', 'INSERT'],
      ['sessions', 'DELETE'],
      ['sessions', 'UPDATE (revoked_at)'],
    ];
    for (const [table, privilege] of requiredAuthGrants) {
      await admin.query(`REVOKE ${privilege} ON whispr_app.${table} FROM whispr_runtime`);
      try {
        assert.equal((await request('/readyz')).status, 503, `missing ${table} ${privilege}`);
        assert.equal((await request('/livez')).status, 200);
      } finally {
        await admin.query(`GRANT ${privilege} ON whispr_app.${table} TO whispr_runtime`);
      }
      assert.equal((await request('/readyz')).status, 200, `restored ${table} ${privilege}`);
    }

    const pool = new pg.Pool(databaseConfig(env, 'runtime'));
    t.after(() => pool.end());
    const auth = authStore(pool);
    const identity = { issuer: 'https://accounts.google.com', subject: 'mock-primary-user', email: 'same@example.test' };
    const first = await auth.createSession(identity, 'mock-first-session');
    const replacement = await auth.createSession(identity, 'mock-rotated-session', 'mock-first-session');
    assert.deepEqual(first, replacement);
    assert.equal(await auth.session('mock-first-session'), null);
    assert.deepEqual(await auth.session('mock-rotated-session'), first);
    const different = await auth.createSession({ ...identity, subject: 'different-subject' }, 'mock-other-session');
    assert.notEqual(different.id, first.id);
    const foreign = await auth.createSession({ ...identity, issuer: 'https://elsewhere.test' }, 'mock-other-issuer');
    assert.notEqual(foreign.id, first.id);
    assert.equal((await runtime.query(
      'SELECT count(*)::int AS n FROM whispr_app.sessions WHERE token_hash = $1', ['mock-rotated-session'],
    )).rows[0].n, 0);
    await auth.revoke('mock-other-session');
    assert.equal(await auth.session('mock-other-session'), null);
    await admin.query("UPDATE whispr_app.sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1",
      [tokenHash('mock-rotated-session')]);
    assert.equal(await auth.session('mock-rotated-session'), null);

    const flow = { state: 'mock-state', nonce: 'mock-nonce', verifier: 'mock-verifier' };
    await auth.beginFlow('mock-flow-token', flow);
    assert.equal(await auth.takeFlow('mock-flow-token', 'wrong-state'), undefined);
    const takes = await Promise.all([auth.takeFlow('mock-flow-token', flow.state), auth.takeFlow('mock-flow-token', flow.state)]);
    assert.deepEqual(takes.filter(Boolean), [flow]);
    await auth.beginFlow('mock-expired-flow', flow);
    await admin.query("UPDATE whispr_app.auth_flows SET expires_at = now() - interval '1 minute' WHERE token_hash = $1",
      [tokenHash('mock-expired-flow')]);
    assert.equal(await auth.takeFlow('mock-expired-flow', flow.state), undefined);
    assert.equal((await runtime.query("SELECT count(*)::int AS n FROM whispr_app.accounts")).rows[0].n, 3);

    const { rows: [saved] } = await admin.query("SELECT checksum FROM whispr_meta.schema_migrations WHERE version = '0001'");
    await admin.query("UPDATE whispr_meta.schema_migrations SET checksum = 'drift' WHERE version = '0001'");
    assert.equal((await request('/readyz')).status, 503);
    await assert.rejects(migrate());
    await admin.query("UPDATE whispr_meta.schema_migrations SET checksum = $1 WHERE version = '0001'", [saved.checksum]);
    assert.equal((await request('/readyz')).status, 200);

    // The disposable fixture has no application data; leave the ledger intact.
    await admin.query('DROP SCHEMA whispr_app CASCADE');
    assert.equal((await request('/readyz')).status, 503);
    assert.equal((await request('/livez')).status, 200);
    api.kill('SIGTERM');
    assert.deepEqual(await stopped, [0, null]);
  });
