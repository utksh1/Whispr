// Real-Postgres integration tests for devices (#36), the mailbox (#39) and verification (#4).
// Run with: npm run test:integration (starts a throwaway PostgreSQL container).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io } from 'socket.io-client';
import { openHistoryPart, openSignal, sealHistoryPart, sealSignal } from '../../client/src/lib/whispr/envelope.js';
import { exportPrivateJwk } from '../../client/src/lib/whispr/keys.js';
import { createHmac } from 'node:crypto';
import { iceConfig } from '../src/calls.js';
import { MAX_MEDIA_BYTES, sweepMedia } from '../src/media.js';
import { dispatchPushOnce } from '../src/push.js';
import { objectStorage } from '../src/storage.js';
import { sweepOnce } from '../src/sweeper.js';
import { TestDevice } from './support/device.js';
import { startHarness, testMedia, WEB_ORIGIN } from './support/harness.js';
import { testPushConfig } from './support/push-keys.js';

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


test('web push: offline peer devices get one content-free push; online, own and dead devices do not', async t => {
  const push = testPushConfig();
  const h = await startHarness(t, { push });
  const [alice, bob] = await pair(h);
  const alice2 = await secondDevice(h, alice, 'laptop');
  await alice2.register('pair');
  await alice.approve(alice2);
  await alice2.completePairing();
  const endpoint = id => 'https://fcm.googleapis.com/fcm/send/' + id;

  assert.deepEqual((await bob.api.get('/v1/push')).body, { enabled: true, publicKey: push.publicKey });
  assert.equal((await bob.api.put('/v1/devices/self/push', { endpoint: 'https://evil.test/x' })).status, 400);
  assert.equal((await bob.api.put('/v1/devices/self/push', { endpoint: endpoint(bob.deviceId) })).status, 200);
  assert.equal((await alice2.api.put('/v1/devices/self/push', { endpoint: endpoint(alice2.deviceId) })).status, 200);

  const pushed = [];
  const dispatch = (status = 201) => dispatchPushOnce(h.pool, push, async url => { pushed.push(url); return status; });
  const makeDue = id => h.admin.query(`UPDATE whispr_app.deliveries SET push_at = now() - interval '1 second'
    WHERE message_id = $1 AND push_at IS NOT NULL`, [id]);

  // Not yet due: an online device ACKs within the delay and is never pushed.
  const first = await alice.send(bob.accountId, 'hi');
  const due = await h.admin.query(`SELECT recipient_device_id AS id, push_at IS NOT NULL AS due
    FROM whispr_app.deliveries WHERE message_id = $1 ORDER BY 1`, [first.messageId]);
  assert.deepEqual(Object.fromEntries(due.rows.map(r => [r.id, r.due])),
    { [bob.deviceId]: true, [alice2.deviceId]: false }, 'own-device copies never push');
  assert.deepEqual(await dispatch(), { sent: 0, gone: 0, rejected: 0, failed: 0 });
  await bob.ack([first.messageId]);
  await makeDue(first.messageId);
  assert.deepEqual(await dispatch(), { sent: 0, gone: 0, rejected: 0, failed: 0 });

  // Two unread messages to an offline device: one push, then nothing more for them.
  const second = await alice.send(bob.accountId, 'are you there?');
  const third = await alice.send(bob.accountId, 'ping');
  await makeDue(second.messageId);
  await makeDue(third.messageId);
  assert.deepEqual(await dispatch(), { sent: 1, gone: 0, rejected: 0, failed: 0 });
  assert.deepEqual(pushed, [endpoint(bob.deviceId)]);
  assert.deepEqual(await dispatch(), { sent: 0, gone: 0, rejected: 0, failed: 0 });

  const subscribed = id => h.admin.query('SELECT 1 FROM whispr_app.push_subscriptions WHERE device_id = $1', [id])
    .then(result => result.rowCount === 1);

  // 403 can mean our own VAPID setup is wrong: it is reported, and the subscription is kept.
  const rejectedMessage = await alice.send(bob.accountId, 'rejected');
  await makeDue(rejectedMessage.messageId);
  assert.deepEqual(await dispatch(403), { sent: 0, gone: 0, rejected: 1, failed: 0 });
  assert.equal(await subscribed(bob.deviceId), true);

  // A push service that says the subscription is gone removes it.
  const fourth = await alice.send(bob.accountId, 'last one');
  await makeDue(fourth.messageId);
  assert.deepEqual(await dispatch(410), { sent: 0, gone: 1, rejected: 0, failed: 0 });
  assert.equal(await subscribed(bob.deviceId), false);

  // One browser endpoint moves to whichever device registers it last (e.g. another account in the same browser).
  const shared = endpoint('shared-browser');
  assert.equal((await alice2.api.put('/v1/devices/self/push', { endpoint: shared })).status, 200);
  assert.equal((await bob.api.put('/v1/devices/self/push', { endpoint: shared })).status, 200);
  assert.equal(await subscribed(alice2.deviceId), false);
  assert.equal(await subscribed(bob.deviceId), true);
  assert.equal((await alice2.api.put('/v1/devices/self/push', { endpoint: endpoint(alice2.deviceId) })).status, 200);

  // Unsubscribing and revocation both remove a subscription.
  assert.equal((await bob.api.put('/v1/devices/self/push', { endpoint: endpoint(bob.deviceId) })).status, 200);
  assert.equal((await bob.api.del('/v1/devices/self/push')).status, 204);
  assert.equal(await subscribed(bob.deviceId), false);
  assert.equal(await subscribed(alice2.deviceId), true);
  assert.equal((await alice.api.post(`/v1/devices/${alice2.deviceId}/revoke`)).status, 204);
  assert.equal(await subscribed(alice2.deviceId), false);
});

test('history transfer: own devices only, idempotent parts, flagged when complete, cleaned on revoke and expiry', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  const alice2 = await secondDevice(h, alice, 'laptop');
  await alice2.register('pair');
  await alice.approve(alice2);
  await alice2.completePairing();
  const target = { id: alice2.deviceId, prekeyId: alice2.currentPrekey.prekeyId, prekey: alice2.currentPrekey.prekey };
  const seal = (from, { transfer = randomUUID(), index = 0, count = 1, bytes = new Uint8Array([index]), to = target } = {}) =>
    sealHistoryPart({ account: from.accountId, sender: from.deviceId, signingPrivateKey: from.signingPrivateKey,
      target: to, transfer, index, count, bytes });
  const upload = async (from, part, id = alice2.deviceId) => from.api.post(`/v1/devices/${id}/history`, part);
  const historyFlag = async () => (await alice2.api.get('/v1/mailbox')).body.history;

  const transfer = randomUUID();
  const first = await seal(alice, { transfer, index: 0, count: 2, bytes: new Uint8Array([1, 2, 3]) });
  assert.deepEqual((await upload(alice, first)).body, { received: 1, count: 2 });
  assert.deepEqual((await upload(alice, first)).body, { received: 1, count: 2 }, 'a retried part is not stored twice');
  assert.equal(await historyFlag(), false, 'an incomplete transfer is not announced');
  assert.deepEqual((await upload(alice, await seal(alice, { transfer, index: 1, count: 2 }))).body, { received: 2, count: 2 });
  assert.equal(await historyFlag(), true);
  assert.equal((await alice.api.get('/v1/mailbox')).body.history, false, 'only the addressed device sees it');

  const { body: listed } = await alice2.api.get('/v1/devices/self/history');
  assert.deepEqual(listed.transfers, [{ transfer, senderDevice: alice.deviceId, count: 2, received: 2 }]);
  const { body: page } = await alice2.api.get(`/v1/devices/self/history/${transfer}?after=-1`);
  assert.deepEqual(page.parts.map(p => p.index), [0, 1]);
  const opened = await openHistoryPart({ part: page.parts[0].part, self: { account: alice.accountId, device: alice2.deviceId },
    senderSigningKey: alice.signingKey, prekeys: alice2.prekeys });
  assert.deepEqual([...opened.bytes], [1, 2, 3]);
  const dump = await h.admin.query('SELECT string_agg(payload, \'\') AS all FROM whispr_app.history_parts');
  assert.ok(!dump.rows[0].all.includes('AQID'), 'parts are stored as ciphertext only');

  // Other accounts, forged headers, self-targets and changed part counts are refused.
  const bobPart = await seal(bob, { to: target });
  assert.equal((await upload(bob, bobPart)).body.error, 'device_not_found');
  const toAlice = { id: alice.deviceId, prekeyId: alice.currentPrekey.prekeyId, prekey: alice.currentPrekey.prekey };
  assert.equal((await upload(alice2, await seal(alice, { to: toAlice }), alice.deviceId)).body.error,
    'history_header_mismatch', 'a part must name the uploading device as its sender');
  assert.equal((await upload(alice, await seal(alice, { to: { ...target, id: alice.deviceId } }), alice.deviceId)).body.error,
    'invalid_history_target');
  assert.equal((await upload(alice, await seal(alice, { transfer, index: 0, count: 3 }))).body.error,
    'history_transfer_conflict');
  assert.equal((await alice2.api.get('/v1/devices/self/history/not-a-uuid')).status, 404);

  const openTransfers = async () => (await alice2.api.get('/v1/devices/self/history')).body.transfers.map(t => t.transfer);

  // A newer transfer from the same sender replaces its earlier ones, finished or abandoned.
  const replacement = randomUUID();
  assert.equal((await upload(alice, await seal(alice, { transfer: replacement, count: 2 }))).status, 202);
  assert.deepEqual(await openTransfers(), [replacement]);

  // At most three open transfers per device across senders (other senders' rows are planted directly).
  const planted = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, id] of planted.entries()) {
    await h.admin.query(`INSERT INTO whispr_app.history_parts
      (target_device_id, transfer_id, part_index, part_count, sender_device_id, payload, created_at)
      VALUES ($1, $2, 0, 2, $3, '{}', now() - $4 * interval '1 hour')`,
    [alice2.deviceId, id, i === 2 ? alice2.deviceId : bob.deviceId, 3 - i]);
  }
  assert.equal((await upload(alice, await seal(alice, { count: 2 }))).body.error, 'history_target_busy');
  assert.deepEqual((await openTransfers()).sort(), [...planted, replacement].sort(), 'a refused upload changes nothing');

  assert.equal((await alice2.api.del(`/v1/devices/self/history/${planted[2]}`)).status, 204);
  assert.deepEqual((await openTransfers()).sort(), [planted[0], planted[1], replacement].sort());

  // The sweeper drops transfers after 7 days, and incomplete ones after a day without progress.
  await h.admin.query(`UPDATE whispr_app.history_parts SET created_at = now() - interval '8 days' WHERE transfer_id = $1`,
    [planted[0]]);
  await h.admin.query(`UPDATE whispr_app.history_parts SET created_at = now() - interval '25 hours' WHERE transfer_id = $1`,
    [planted[1]]);
  assert.equal((await sweepOnce(h.pool)).history, 2);
  assert.deepEqual(await openTransfers(), [replacement]);

  // Revocation deletes parts addressed to the revoked device.
  assert.equal((await upload(alice, await seal(alice))).status, 202);
  assert.equal((await alice.api.post(`/v1/devices/${alice2.deviceId}/revoke`)).status, 204);
  const left = await h.admin.query('SELECT count(*)::int AS n FROM whispr_app.history_parts WHERE target_device_id = $1',
    [alice2.deviceId]);
  assert.equal(left.rows[0].n, 0);
});

test('media: direct upload of exact size, completion by the uploader only, download by ID, quota and cleanup', async t => {
  const config = await testMedia();
  const h = await startHarness(t, { media: config });
  const storage = objectStorage(config);
  const [alice, bob] = await pair(h);
  const bytes = new Uint8Array(4096).map((_, i) => i % 251);
  const putBlob = (url, body, type = 'application/octet-stream') =>
    fetch(url, { method: 'PUT', body, headers: { Origin: WEB_ORIGIN, 'Content-Type': type } });

  assert.deepEqual((await alice.api.get('/v1/media')).body, { enabled: true, maxBytes: 25 * 1024 * 1024 });
  for (const body of [{ size: 0 }, { size: MAX_MEDIA_BYTES + 1 }, { size: 1.5 }, { size: 10, name: 'x' }, {}]) {
    assert.equal((await alice.api.post('/v1/media', body)).status, 400, JSON.stringify(body));
  }

  const created = await alice.api.post('/v1/media', { size: bytes.length });
  assert.equal(created.status, 201);
  const { id, upload } = created.body;
  assert.deepEqual({ method: upload.method, headers: upload.headers },
    { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal((await alice.api.post(`/v1/media/${id}/complete`, {})).body.error, 'media_not_uploaded');
  assert.equal((await bob.api.get(`/v1/media/${id}`)).status, 404, 'nothing to download before completion');
  // The signed URL fixes the size: a longer or shorter body is refused by storage itself.
  assert.notEqual((await putBlob(upload.url, bytes.subarray(1))).status, 200);
  // The content type is signed too: nothing can be stored to be served back as a web page.
  assert.notEqual((await putBlob(upload.url, bytes, 'text/html')).status, 200);
  const put = await putBlob(upload.url, bytes);
  assert.equal(put.status, 200);
  assert.equal(put.headers.get('access-control-allow-origin'), WEB_ORIGIN);
  assert.equal((await bob.api.post(`/v1/media/${id}/complete`, {})).status, 404, 'only the uploading device completes');
  assert.deepEqual((await alice.api.post(`/v1/media/${id}/complete`, {})).body, { id });
  assert.deepEqual((await alice.api.post(`/v1/media/${id}/complete`, {})).body, { id }, 'completion is idempotent');

  // Any active device holding the ID (it travels inside the encrypted message) gets a short-lived URL.
  const { url } = (await bob.api.get(`/v1/media/${id}`)).body;
  const fetched = await fetch(url, { headers: { Origin: WEB_ORIGIN } });
  assert.deepEqual(new Uint8Array(await fetched.arrayBuffer()), bytes);
  assert.equal((await bob.api.get(`/v1/media/${randomUUID()}`)).status, 404);

  // An object uploaded with a different size than reserved is never completed.
  const short = (await alice.api.post('/v1/media', { size: 10 })).body;
  await h.admin.query('UPDATE whispr_app.media_objects SET size = 11 WHERE id = $1', [short.id]);
  assert.equal((await putBlob(short.upload.url, new Uint8Array(10))).status, 200);
  assert.equal((await alice.api.post(`/v1/media/${short.id}/complete`, {})).body.error, 'media_size_mismatch');

  // Daily quota per account.
  await h.admin.query(`INSERT INTO whispr_app.media_objects (id, account_id, uploader_device_id, size, expires_at)
    SELECT gen_random_uuid(), $1, $2, 26214428, now() + interval '1 day' FROM generate_series(1, 41)`,
  [bob.accountId, bob.deviceId]);
  assert.equal((await bob.api.post('/v1/media', { size: 26214428 })).body.error, 'media_quota_exceeded');
  assert.equal((await alice.api.post('/v1/media', { size: 10 })).status, 201, 'quotas are per account');

  // The sweeper deletes expired objects from storage and abandoned reservations.
  await h.admin.query(`UPDATE whispr_app.media_objects SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);
  await h.admin.query(`UPDATE whispr_app.media_objects SET created_at = now() - interval '2 hours' WHERE id = $1`, [short.id]);
  assert.equal(await storage.size(`media/${id}`), bytes.length);
  let swept = 0;
  for (let n; (n = (await sweepMedia(h.pool, storage)).deleted) > 0;) swept += n;
  assert.ok(swept >= 2);
  // One object the store refuses to delete keeps its row and does not hold back the others.
  const stuck = (await alice.api.post('/v1/media', { size: 10 })).body.id;
  const other = (await alice.api.post('/v1/media', { size: 10 })).body.id;
  await h.admin.query(`UPDATE whispr_app.media_objects SET created_at = now() - interval '2 hours' WHERE id = ANY($1::uuid[])`,
    [[stuck, other]]);
  const flaky = { remove: async key => { if (key.endsWith(stuck)) throw new Error('storage_unavailable'); } };
  assert.deepEqual(await sweepMedia(h.pool, flaky), { deleted: 1, failed: 1 });
  const { rows: kept } = await h.admin.query('SELECT id FROM whispr_app.media_objects WHERE id = ANY($1::uuid[])', [[stuck, other]]);
  assert.deepEqual(kept.map(row => row.id), [stuck]);
  assert.equal(await storage.size(`media/${id}`), null);
  assert.equal(await storage.size(`media/${short.id}`), null);
  const { rows: left } = await h.admin.query('SELECT id FROM whispr_app.media_objects WHERE id = ANY($1::uuid[])', [[id, short.id]]);
  assert.deepEqual(left, []);
  assert.equal((await bob.api.get(`/v1/media/${id}`)).status, 404);
});

test('call signals: sealed per device, relayed once, own devices reachable, stale and revoked ones dropped', async t => {
  const ice = iceConfig({ STUN_URLS: 'stun:stun.example.org:3478', TURN_URLS: 'turn:turn.example.org:3478?transport=udp,turns:turn.example.org:5349',
    TURN_SECRET: 's'.repeat(40) });
  const h = await startHarness(t, { ice });
  const [alice, bob] = await pair(h);
  const alice2 = await secondDevice(h, alice, 'laptop');
  await alice2.register('pair');
  await alice.approve(alice2);
  await alice2.completePairing();
  const call = randomUUID();
  const seal = (from, to, payload, extra = {}) => sealSignal({
    sender: { account: from.accountId, device: from.deviceId, signingPrivateKey: from.signingPrivateKey },
    recipient: { account: to.accountId, device: to.deviceId, prekeyId: to.currentPrekey.prekeyId, prekey: to.currentPrekey.prekey },
    call, sentAt: Date.now(), payload, ...extra });
  const send = async (from, peer, items) => from.api.post('/v1/calls/signals', { recipientAccountId: peer,
    signals: await Promise.all(items.map(async ([to, payload]) => ({ recipientDeviceId: to.deviceId, envelope: await seal(from, to, payload) }))) });

  const fetchSignals = async device => (await device.api.post('/v1/calls/signals/fetch', {})).body.signals;
  const ackAll = async device => {
    const signals = await fetchSignals(device);
    if (signals.length) await device.api.post('/v1/calls/signals/ack', { upTo: signals.at(-1).seq });
    return signals;
  };

  // Alice offers to Bob; Bob opens it end to end, and it stays until he acknowledges it.
  assert.equal((await send(alice, bob.accountId, [[bob, { kind: 'offer', sdp: 'v=0 test', video: true }]])).status, 202);
  const fetched = await fetchSignals(bob);
  assert.equal(fetched.length, 1);
  const opened = await openSignal({ envelope: fetched[0].envelope, self: { account: bob.accountId, device: bob.deviceId },
    senderSigningKey: alice.signingKey, prekeys: bob.prekeys });
  assert.deepEqual(opened.payload, { kind: 'offer', sdp: 'v=0 test', video: true });
  assert.equal((await fetchSignals(bob)).length, 1, 'not lost if the device fails before acknowledging');
  assert.equal((await bob.api.post('/v1/calls/signals/ack', { upTo: fetched[0].seq })).body.acknowledged, 1);
  assert.deepEqual(await fetchSignals(bob), []);
  assert.equal((await bob.api.post('/v1/calls/signals/ack', { upTo: 'all' })).body.error, 'invalid_ack');
  assert.equal((await alice.api.post('/v1/calls/signals/ack', { upTo: fetched[0].seq })).body.acknowledged, 0,
    'a device acknowledges only its own signals');

  // A sender can reach its own other devices (to stop them ringing), but never itself or another account's devices.
  assert.equal((await send(alice, bob.accountId, [[alice2, { kind: 'handled' }]])).status, 202);
  assert.equal((await ackAll(alice2)).length, 1);
  assert.equal((await send(alice, bob.accountId, [[alice, { kind: 'hangup' }]])).body.error, 'invalid_signals');
  assert.equal((await send(alice, alice.accountId, [[alice2, { kind: 'hangup' }]])).body.error, 'invalid_recipient');
  const forged = await seal(alice, bob, { kind: 'hangup' });
  const misaddressed = await alice.api.post('/v1/calls/signals', { recipientAccountId: bob.accountId,
    signals: [{ recipientDeviceId: alice2.deviceId, envelope: forged }] });
  assert.equal(misaddressed.body.error, 'signal_header_mismatch');
  const asBob = await bob.api.post('/v1/calls/signals', { recipientAccountId: alice.accountId,
    signals: [{ recipientDeviceId: bob.deviceId, envelope: forged }] });
  assert.equal(asBob.body.error, 'signal_header_mismatch', 'a device cannot relay a signal it did not sign as sender');

  // Signals older than two minutes are never handed out.
  assert.equal((await send(alice, bob.accountId, [[bob, { kind: 'cancel' }]])).status, 202);
  await h.admin.query(`UPDATE whispr_app.call_signals SET created_at = now() - interval '3 minutes' WHERE recipient_device_id = $1`,
    [bob.deviceId]);
  assert.deepEqual(await fetchSignals(bob), []);
  await sweepOnce(h.pool);
  const { rows: [{ n: left }] } = await h.admin.query('SELECT count(*)::int AS n FROM whispr_app.call_signals WHERE recipient_device_id = $1',
    [bob.deviceId]);
  assert.equal(left, 0, 'the sweeper drops stale signals');

  // Revocation drops signals to and from the device, and a revoked device cannot be signalled.
  assert.equal((await send(bob, alice.accountId, [[alice2, { kind: 'offer', sdp: 'v=0', video: false }]])).status, 202);
  assert.equal((await alice.api.post(`/v1/devices/${alice2.deviceId}/revoke`)).status, 204);
  const { rows: [{ n: revoked }] } = await h.admin.query('SELECT count(*)::int AS n FROM whispr_app.call_signals WHERE recipient_device_id = $1',
    [alice2.deviceId]);
  assert.equal(revoked, 0);
  assert.equal((await send(bob, alice.accountId, [[alice2, { kind: 'hangup' }]])).body.error, 'device_list_stale');

  // ICE servers: STUN as configured, TURN with an expiring credential coturn can check with the shared secret.
  const { iceServers, expiresAt } = (await bob.api.get('/v1/calls/ice')).body;
  assert.deepEqual(iceServers[0], { urls: 'stun:stun.example.org:3478' });
  const turn = iceServers[1];
  assert.deepEqual(turn.urls, ['turn:turn.example.org:3478?transport=udp', 'turns:turn.example.org:5349']);
  assert.match(turn.username, new RegExp(`^${expiresAt}:[0-9a-f]{24}$`));
  const again = (await bob.api.get('/v1/calls/ice')).body.iceServers[1];
  assert.equal(again.username.split(':')[1], turn.username.split(':')[1], 'one TURN user per account, so its quota applies');
  assert.notEqual((await alice.api.get('/v1/calls/ice')).body.iceServers[1].username.split(':')[1], turn.username.split(':')[1]);
  assert.equal(turn.credential, createHmac('sha1', 's'.repeat(40)).update(turn.username).digest('base64'));
  assert.ok(expiresAt > Date.now() / 1000 + 3000);

  // One account can send another only a call's worth of signals per minute.
  let limited = false;
  for (let i = 0; i < 40 && !limited; i += 1) {
    limited = (await send(bob, alice.accountId, [[alice, { kind: 'hangup' }]])).body.error === 'rate_limited';
  }
  assert.ok(limited);
});

test('media is refused cleanly when no object storage is configured', async t => {
  const h = await startHarness(t);
  const [alice] = await pair(h);
  assert.deepEqual((await alice.api.get('/v1/media')).body, { enabled: false, maxBytes: 25 * 1024 * 1024 });
  assert.equal((await alice.api.post('/v1/media', { size: 10 })).body.error, 'media_disabled');
});

test('web push is refused cleanly when the server has no VAPID keys', async t => {
  const h = await startHarness(t);
  const [alice, bob] = await pair(h);
  assert.deepEqual((await bob.api.get('/v1/push')).body, { enabled: false });
  const response = await bob.api.put('/v1/devices/self/push', { endpoint: 'https://fcm.googleapis.com/fcm/send/x' });
  assert.equal(response.body.error, 'push_unavailable');
  const sent = await alice.send(bob.accountId, 'no push');
  const { rows } = await h.admin.query('SELECT count(*)::int AS n FROM whispr_app.deliveries WHERE message_id = $1 ' +
    'AND push_at IS NOT NULL', [sent.messageId]);
  assert.equal(rows[0].n, 0);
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
