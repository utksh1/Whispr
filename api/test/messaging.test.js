// Real-Postgres integration tests for devices (#36), the mailbox (#39) and verification (#4).
// Run with: npm run test:integration (starts a throwaway PostgreSQL container).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io } from 'socket.io-client';
import { exportPrivateJwk } from '../../client/src/lib/whispr/keys.js';
import { sweepOnce } from '../src/sweeper.js';
import { TestDevice } from './support/device.js';
import { startHarness, WEB_ORIGIN } from './support/harness.js';

const tag = () => randomUUID().slice(0, 8);

async function pair(h, names = ['alice', 'bob']) {
  const id = tag();
  const [a, b] = await Promise.all(names.map(n => TestDevice.signIn(h, n + '-' + id, n + '-' + id)));
  assert.equal((await a.register()).status, 201);
  assert.equal((await b.register()).status, 201);
  return [a, b];
}

async function subjectOf(h, device) {
  const { rows: [row] } = await h.admin.query('SELECT subject FROM whispr_app.accounts WHERE id = $1', [device.accountId]);
  return row.subject;
}

async function secondDevice(h, owner, label) {
  return new TestDevice(await h.signIn(await subjectOf(h, owner)), owner.accountId, label);
}

test('two accounts exchange messages; ciphertext is deleted on ACK and no plaintext reaches the DB', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const found = await alice.api.get('/v1/directory?q=bob-');
  assert.ok(found.body.results.some(r => r.accountId === bob.accountId));
  assert.ok(!found.body.results.some(r => r.accountId === alice.accountId));

  const secret = 'meet at the usual place ' + tag();
  const sent = await alice.send(bob.accountId, secret);
  assert.equal(sent.status, 202);
  assert.deepEqual(sent.body, { messageId: sent.messageId, accepted: 1, duplicate: 0 });

  const dump = await h.admin.query(`SELECT string_agg(t, '') AS all FROM (
    SELECT p::text AS t FROM whispr_app.pending_envelopes p UNION ALL SELECT d::text FROM whispr_app.deliveries d) x`);
  assert.ok(!dump.rows[0].all.includes(secret), 'plaintext must never be stored');

  const inbox = await bob.receive();
  assert.deepEqual(inbox.messages.map(m => m.text), [secret]);
  assert.equal(inbox.messages[0].header.senderDevice, alice.deviceId);
  assert.equal((await bob.ack([sent.messageId])).body.acknowledged, 1);
  assert.equal((await bob.receive()).messages.length, 0);
  const left = await h.admin.query('SELECT count(*)::int AS n FROM whispr_app.pending_envelopes WHERE message_id = $1',
    [sent.messageId]);
  assert.equal(left.rows[0].n, 0);
  const status = await alice.api.post('/v1/deliveries/query', { messageIds: [sent.messageId] });
  assert.deepEqual(status.body.deliveries[sent.messageId], { pending: 0, delivered: 1, expired: 0 });
});

test('retries are idempotent and concurrent sends are each delivered exactly once', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const messageId = randomUUID();
  const first = await alice.send(bob.accountId, 'once', { messageId });
  const retry = await alice.api.post('/v1/messages', { messageId, recipientAccountId: bob.accountId,
    envelopes: first.envelopes });
  assert.deepEqual(retry.body, { messageId, accepted: 0, duplicate: 1 });

  const burst = await Promise.all(Array.from({ length: 25 }, (_, i) => alice.send(bob.accountId, 'n' + i)));
  assert.ok(burst.every(r => r.status === 202));
  const { messages } = await bob.receive();
  assert.equal(messages.length, 26);
  assert.equal(new Set(messages.map(m => m.messageId)).size, 26);

  // Another account cannot hijack an existing message id.
  const mallory = await TestDevice.signIn(h, 'mallory-' + tag(), 'mallory-' + tag());
  await mallory.register();
  assert.equal((await mallory.send(bob.accountId, 'x', { messageId })).body.error, 'message_id_conflict');
});

test('pairing: a pending device cannot message, gets the identity key after approval, and joins fan-out', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const alice2 = await secondDevice(h, alice, 'laptop');
  assert.equal((await alice2.register('pair')).status, 201);
  assert.equal((await alice2.api.get('/v1/mailbox')).body.error, 'device_not_active');
  assert.equal((await alice2.completePairing()).status, 404);

  // Before approval, fan-out excludes the pending device; after, omitting it is stale.
  assert.equal((await bob.send(alice.accountId, 'pre-approval')).status, 202);
  assert.equal((await alice.approve(alice2)).status, 200);
  const paired = await alice2.completePairing();
  assert.equal(paired.status, 200);
  assert.equal(alice2.identityKey, alice.identityKey);
  assert.equal(paired.jwk.x, (await exportPrivateJwk(alice.identityPrivateKey)).x);

  const stale = await bob.send(alice.accountId, 'stale', { omit: [alice2.deviceId] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'device_list_stale');
  assert.ok(stale.body.devices[alice.accountId].includes(alice2.deviceId));

  const fresh = await bob.send(alice.accountId, 'to both devices');
  assert.equal(fresh.body.accepted, 2);
  assert.deepEqual((await alice2.receive()).messages.map(m => m.text), ['to both devices']);
  // Self-sync: alice's send also reaches alice2, filed under the peer.
  await alice.send(bob.accountId, 'from phone');
  const synced = (await alice2.receive()).messages.find(m => m.text === 'from phone');
  assert.equal(synced.header.peerAccount, bob.accountId);
});

test('revocation ends sessions, drops pending mail and excludes the device from new deliveries', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const bob2 = await secondDevice(h, bob, 'tablet');
  await bob2.register('pair');
  await bob.approve(bob2);
  await bob2.completePairing();
  const before = await alice.send(bob.accountId, 'before revoke');
  assert.equal(before.body.accepted, 2);
  assert.equal((await bob.api.post(`/v1/devices/${bob2.deviceId}/revoke`)).status, 204);

  assert.equal((await bob2.api.get('/v1/mailbox')).status, 401);
  const pending = await h.admin.query(`SELECT count(*)::int AS n FROM whispr_app.pending_envelopes
    WHERE recipient_device_id = $1`, [bob2.deviceId]);
  assert.equal(pending.rows[0].n, 0);
  const keys = await alice.api.get(`/v1/accounts/${bob.accountId}/keys`);
  assert.deepEqual(keys.body.devices.map(d => d.id), [bob.deviceId]);

  // Still addressing the revoked device is refused as a stale device list.
  const resend = await alice.api.post('/v1/messages', { messageId: before.messageId,
    recipientAccountId: bob.accountId, envelopes: before.envelopes });
  assert.equal(resend.status, 409);
  assert.equal(resend.body.error, 'device_list_stale');
});

test('accounts cannot touch each other\'s devices, mail or keys', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const sent = await alice.send(bob.accountId, 'private');
  assert.equal((await alice.api.post(`/v1/devices/${bob.deviceId}/revoke`)).status, 404);
  assert.equal((await alice.ack([sent.messageId])).body.acknowledged, 0);
  assert.equal((await bob.receive()).messages.length, 1, 'mail survives a foreign ACK');
  const rotated = await alice.api.put('/v1/devices/self/prekey', await bob.prekeyBundle());
  assert.equal(rotated.body.error, 'bad_prekey_signature');

  // The server rejects envelopes claiming another sender.
  const spoof = structuredClone(sent.envelopes);
  spoof[0].envelope.header.senderDevice = bob.deviceId;
  const forged = await alice.api.post('/v1/messages', { messageId: sent.messageId, recipientAccountId: bob.accountId,
    envelopes: spoof });
  assert.equal(forged.body.error, 'envelope_header_mismatch');
});

test('a substituted identity key is rejected and an identity reset is visible to contacts', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const mallory = await TestDevice.signIn(h, 'mallory-' + tag(), 'mallory-' + tag());
  await mallory.register();
  // Bob's devices checked against any key other than the pinned one are excluded entirely.
  assert.equal((await alice.verifiedDevices(bob.accountId, mallory.identityKey)).length, 0);
  assert.equal((await alice.verifiedDevices(bob.accountId, bob.identityKey)).length, 1);
  // Reset identity rotates the account key and revokes every other device.
  const bobNew = await secondDevice(h, bob, 'new-phone');
  assert.equal((await bobNew.register('reset')).status, 201);
  const keys = await alice.api.get(`/v1/accounts/${bob.accountId}/keys`);
  assert.notEqual(keys.body.identityKey, bob.identityKey);
  assert.equal(keys.body.identityVersion, 2);
  assert.deepEqual(keys.body.devices.map(d => d.id), [bobNew.deviceId]);
  assert.equal((await alice.verifiedDevices(bob.accountId, bob.identityKey)).length, 0, 'old pin rejects new key');
  assert.equal((await bob.api.get('/v1/mailbox')).status, 401, 'old device is revoked');
});

test('prekey rotation requires an increasing revision and old prekeys still open in-flight mail', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  await alice.send(bob.accountId, 'sealed to prekey 1');
  const next = await bob.prekeyBundle();
  assert.equal((await bob.api.put('/v1/devices/self/prekey', next)).status, 200);
  assert.equal((await bob.api.put('/v1/devices/self/prekey', next)).body.error, 'stale_prekey_revision');
  await alice.send(bob.accountId, 'sealed to prekey 2');
  const texts = (await bob.receive()).messages.map(m => [m.text, m.header.prekeyId]);
  assert.deepEqual(texts, [['sealed to prekey 1', 1], ['sealed to prekey 2', 2]]);
});

test('expiry marks deliveries expired and deletes ciphertext', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const sent = await alice.send(bob.accountId, 'will expire');
  await h.admin.query(`UPDATE whispr_app.deliveries SET expires_at = now() - interval '1 second'
    WHERE message_id = $1`, [sent.messageId]);
  assert.ok((await sweepOnce(h.pool)).expired >= 1);
  assert.equal((await bob.receive()).messages.length, 0);
  const status = await alice.api.post('/v1/deliveries/query', { messageIds: [sent.messageId] });
  assert.deepEqual(status.body.deliveries[sent.messageId], { pending: 0, delivered: 0, expired: 1 });
});

test('socket hints arrive after commit; a missed hint loses nothing; foreign origins are refused', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const connect = origin => {
    const socket = io(h.base, { path: '/socket.io', transports: ['websocket'], reconnection: false,
      extraHeaders: { cookie: bob.api.cookie, origin } });
    t.after(() => socket.close());
    return socket;
  };
  const socket = connect(WEB_ORIGIN);
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject); });
  const hint = new Promise(resolve => socket.once('mailbox', resolve));
  await alice.send(bob.accountId, 'live');
  await hint;
  socket.close();
  await alice.send(bob.accountId, 'while offline');
  assert.deepEqual((await bob.receive()).messages.map(m => m.text), ['live', 'while offline']);

  const stranger = connect('https://evil.example');
  await assert.rejects(new Promise((resolve, reject) => {
    stranger.on('connect', resolve); stranger.on('connect_error', reject);
  }));
});

test('CSRF, origin and content-type checks guard every write', async t => {
  const h = await startHarness(t);
  const [alice] = await pair(h);
  const body = { handle: 'x' + tag(), displayName: 'X' };
  assert.equal((await alice.api.raw('PUT', '/v1/me/profile', body, { 'X-Whispr-CSRF': '' })).body.error, 'csrf_denied');
  assert.equal((await alice.api.raw('PUT', '/v1/me/profile', body, { Origin: 'https://evil.example' })).status, 403);
  const plain = await fetch(alice.api.base + '/v1/me/profile', { method: 'PUT', body: JSON.stringify(body),
    headers: { cookie: alice.api.cookie, Origin: WEB_ORIGIN, 'X-Whispr-CSRF': '1', 'content-type': 'text/plain' } });
  assert.equal(plain.status, 415);
  assert.equal((await fetch(alice.api.base + '/v1/me')).status, 401);
});


test('Google sign-in alone cannot recover an established device identity', async t => {
  const harness = await startHarness(t);
  const original = await TestDevice.signIn(harness, 'recovery-negative', 'recovery-negative');
  assert.equal((await original.register()).status, 201);
  const attempt = await TestDevice.signIn(harness, 'recovery-negative');
  const response = await attempt.register('recover');
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'bad_certificate');
  const { body } = await original.api.get('/v1/devices');
  assert.deepEqual(body.devices.map(device => device.status), ['active']);
});
