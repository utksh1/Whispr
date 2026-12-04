import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { databaseConfig, serverConfig } from '../src/config.js';
import { healthServer } from '../src/http.js';
import { migrations, checkHistory } from '../src/schema.js';

const env = {
  DB_HOST: 'database.example', DB_NAME: 'whispr',
  DB_RUNTIME_USER: 'runtime', DB_RUNTIME_PASSWORD: 'runtime-placeholder',
  DB_MIGRATOR_USER: 'migrator', DB_MIGRATOR_PASSWORD: 'migrator-placeholder',
};

test('separates roles and applies certificate chain and literal hostname verification', () => {
  const runtime = databaseConfig(env, 'runtime');
  const migrator = databaseConfig(env, 'migration');
  assert.equal(runtime.user, 'runtime');
  assert.equal(migrator.user, 'migrator');
  assert.notEqual(runtime.password, migrator.password);
  assert.equal(runtime.ssl.rejectUnauthorized, true);
  assert.equal(runtime.ssl.checkServerIdentity('ignored', { subjectaltname: 'DNS:database.example' }), undefined);
  assert.equal(runtime.ssl.checkServerIdentity('ignored', { subjectaltname: 'DNS:other.example' }).code,
    'ERR_TLS_CERT_ALTNAME_INVALID');
});

test('rejects insecure production and malformed settings', () => {
  assert.throws(() => databaseConfig({ ...env, NODE_ENV: 'production', DB_TLS_MODE: 'disable' }, 'runtime'));
  assert.throws(() => databaseConfig({ ...env, DB_TLS_MODE: 'verify-ca' }, 'runtime'));
  assert.throws(() => databaseConfig({ ...env, DB_HOST: '/tmp/socket' }, 'runtime'));
  assert.throws(() => databaseConfig({ ...env, DB_RUNTIME_PASSWORD: '' }, 'runtime'));
  assert.throws(() => databaseConfig({ ...env, DB_MIGRATOR_PASSWORD: '' }, 'migration'));
  assert.throws(() => serverConfig({ PORT: '70000' }));
  assert.equal(databaseConfig({ ...env, DB_TLS_MODE: 'disable' }, 'runtime').ssl, false);
});

test('schema manifest rejects drift, unknown versions, and missing migrations on readiness', async () => {
  const expected = await migrations();
  assert.equal(expected[0].version, '0001');
  assert.throws(() => checkHistory([], expected));
  assert.doesNotThrow(() => checkHistory([], expected, true));
  assert.doesNotThrow(() => checkHistory(expected, expected));
  assert.throws(() => checkHistory([{ ...expected[0], checksum: 'wrong' }], expected));
  assert.throws(() => checkHistory([...expected, expected[0]], expected));
});

test('health routes separate liveness from readiness and hide database details', async t => {
  let migrated = false;
  const { server, drain } = healthServer(async () => {
    if (!migrated) throw new Error('internal schema information');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(base + '/livez')).status, 200);
  const unavailable = await fetch(base + '/readyz');
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: 'not_ready' });
  migrated = true;
  assert.equal((await fetch(base + '/readyz', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(base + '/readyz', { method: 'POST' })).status, 405);
  assert.equal((await fetch(base + '/demo')).status, 404);
  assert.equal((await fetch(base + '/app')).status, 404);
  drain();
  assert.equal((await fetch(base + '/readyz')).status, 503);
});
