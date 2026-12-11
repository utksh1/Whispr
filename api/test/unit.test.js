import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { databaseConfig, serverConfig } from '../src/config.js';
import { healthServer } from '../src/http.js';
import { migrations, checkHistory } from '../src/schema.js';
import { objectStorage, presignUrl, storageConfig } from '../src/storage.js';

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

test('presigned URLs match the AWS Signature Version 4 reference example', () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
  const url = presignUrl({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', expires: 86400,
    now: new Date('2013-05-24T00:00:00Z') });
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature'),
    'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
  assert.throws(() => presignUrl({ method: 'GET', url: 'https://s3.test/b/k', region: 'r', accessKeyId: 'a',
    secretAccessKey: 's', expires: 8 * 86400 }), /invalid_expiry/);
});

test('upload URLs sign the exact size and use the public endpoint; storage settings are validated', () => {
  const media = { MEDIA_S3_ENDPOINT: 'http://seaweedfs:8333', MEDIA_S3_PUBLIC_ENDPOINT: 'https://media.example.com',
    MEDIA_S3_BUCKET: 'whispr-media', MEDIA_S3_ACCESS_KEY_ID: 'access', MEDIA_S3_SECRET_ACCESS_KEY: 'secret' };
  assert.equal(storageConfig({}), null);
  const config = storageConfig(media);
  assert.deepEqual({ endpoint: config.endpoint, publicEndpoint: config.publicEndpoint, region: config.region },
    { endpoint: 'http://seaweedfs:8333', publicEndpoint: 'https://media.example.com', region: 'us-east-1' });
  const upload = new URL(objectStorage(config).uploadUrl('media/abc', 1234, 900));
  assert.equal(upload.origin + upload.pathname, 'https://media.example.com/whispr-media/media/abc');
  assert.equal(upload.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host');
  assert.equal(upload.searchParams.get('X-Amz-Expires'), '900');
  // The endpoint is the switch: an example .env with only a bucket name leaves media off instead of failing.
  assert.equal(storageConfig({ MEDIA_S3_BUCKET: 'whispr-media', MEDIA_S3_REGION: 'us-east-1' }), null);
  assert.equal(storageConfig({ ...media, MEDIA_S3_BUCKET: '' }).bucket, 'whispr-media');
  assert.throws(() => storageConfig({ ...media, MEDIA_S3_SECRET_ACCESS_KEY: '' }), /must be set with MEDIA_S3_ENDPOINT/);
  assert.throws(() => storageConfig({ ...media, MEDIA_S3_BUCKET: 'Bad_Bucket' }), /valid bucket/);
  assert.throws(() => storageConfig({ ...media, MEDIA_S3_ENDPOINT: 'http://seaweedfs:8333/path' }), /bare http/);
  assert.throws(() => storageConfig({ ...media, MEDIA_S3_PUBLIC_ENDPOINT: 'http://media.example.com',
    NODE_ENV: 'production' }), /https in production/);
});

test('ICE settings: optional, validated, and TURN always comes with a strong shared secret', async () => {
  const { iceConfig } = await import('../src/calls.js');
  assert.equal(iceConfig({}), null);
  assert.deepEqual(iceConfig({ STUN_URLS: 'stun:stun.example.org' }), { stun: ['stun:stun.example.org'], turn: [], secret: '', ttl: 3600 });
  assert.throws(() => iceConfig({ TURN_URLS: 'turn:turn.example.org:3478' }), /TURN_SECRET/);
  assert.throws(() => iceConfig({ TURN_URLS: 'turn:turn.example.org', TURN_SECRET: 'short' }), /TURN_SECRET/);
  assert.throws(() => iceConfig({ TURN_SECRET: 'x'.repeat(40) }), /TURN_URLS/);
  assert.throws(() => iceConfig({ STUN_URLS: 'http://evil.example' }), /STUN_URLS/);
  assert.throws(() => iceConfig({ TURN_URLS: 'turn:a.example?transport=quic', TURN_SECRET: 'x'.repeat(40) }), /TURN_URLS/);
  assert.throws(() => iceConfig({ STUN_URLS: 'stun:a.example', TURN_TTL_SECONDS: '60' }), /TURN_TTL_SECONDS/);
});

test('a database CA can be given inline as PEM (serverless), never together with a file or with TLS off', () => {
  const pem = '-----BEGIN CERTIFICATE-----\\nMIIB\\n-----END CERTIFICATE-----';
  const config = databaseConfig({ ...env, DB_CA_PEM: pem }, 'runtime');
  assert.equal(config.ssl.ca, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----');
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.throws(() => databaseConfig({ ...env, DB_CA_PEM: 'not a cert' }, 'runtime'), /PEM certificate/);
  assert.throws(() => databaseConfig({ ...env, DB_CA_PEM: pem, DB_CA_FILE: '/x' }, 'runtime'), /not both/);
  assert.throws(() => databaseConfig({ ...env, DB_CA_PEM: pem, DB_TLS_MODE: 'disable' }, 'runtime'), /verified TLS/);
});

test('NOTIFY hints cost a query only where something listens (not on serverless)', async () => {
  const { hintSender } = await import('../src/db.js');
  const sent = [];
  const db = { query: async (sql, params) => { sent.push(params); return { rows: [] }; } };
  await hintSender(false)(db, 'whispr_mailbox', ['00000000-0000-4000-8000-000000000001'], 'mailbox');
  assert.equal(sent.length, 0, 'no round-trip when nothing listens');
  await hintSender(true)(db, 'whispr_mailbox', ['00000000-0000-4000-8000-000000000001'], 'mailbox');
  assert.deepEqual(sent, [['whispr_mailbox', ['00000000-0000-4000-8000-000000000001'], ':mailbox']]);
  await hintSender(true)(db, 'whispr_mailbox', [], 'mailbox');
  assert.equal(sent.length, 1, 'an empty device list never queries');
});

test('the scheduled sweep repeats full passes until the backlog is gone or its time is up', async () => {
  const { drainSweep } = await import('../src/sweeper.js');
  const pass = (expired, sessions = 0) => ({ expired, terminal: 0, sessions, history: 0, stalePendingDevices: 0 });
  const script = [pass(1000), pass(1000, 3), pass(12)];
  const done = await drainSweep(null, { budgetMs: 60_000, sweep: async () => script.shift() });
  assert.deepEqual(done, { expired: 2012, terminal: 0, sessions: 3, history: 0, stalePendingDevices: 0, passes: 3, backlog: false });
  let clock = 0;
  const timed = await drainSweep(null, { budgetMs: 10, now: () => clock, sweep: async () => { clock += 6; return pass(1000); } });
  assert.equal(timed.passes, 2);
  assert.equal(timed.backlog, true, 'reports that work is left when time runs out');
});
