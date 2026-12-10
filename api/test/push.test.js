import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import test from 'node:test';
import { pushConfig, pushEndpoint, sendPush, vapidAuthorization } from '../src/push.js';
import { generatedKeys, SUBJECT, testPushConfig } from './support/push-keys.js';

test('push is optional, and a half-configured or mismatched key pair is refused', () => {
  assert.equal(pushConfig({}), null);
  const keys = generatedKeys();
  const other = generatedKeys();
  assert.throws(() => pushConfig({ WEB_PUSH_PUBLIC_KEY: keys.WEB_PUSH_PUBLIC_KEY, WEB_PUSH_SUBJECT: SUBJECT }),
    /set together/);
  assert.throws(() => pushConfig({ ...keys, WEB_PUSH_SUBJECT: 'ops@whispr.test' }), /WEB_PUSH_SUBJECT/);
  assert.throws(() => pushConfig({ ...keys, WEB_PUSH_PUBLIC_KEY: 'AAAA', WEB_PUSH_SUBJECT: SUBJECT }), /P-256/);
  assert.throws(() => pushConfig({ WEB_PUSH_PUBLIC_KEY: keys.WEB_PUSH_PUBLIC_KEY,
    WEB_PUSH_PRIVATE_KEY: other.WEB_PUSH_PRIVATE_KEY, WEB_PUSH_SUBJECT: SUBJECT }), /private half/);
  const config = pushConfig({ ...keys, WEB_PUSH_SUBJECT: SUBJECT });
  assert.equal(config.publicKey, keys.WEB_PUSH_PUBLIC_KEY);
  assert.equal(config.subject, SUBJECT);
});

test('only https endpoints on known browser push services are accepted', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://web.push.apple.com/QGc3NFY',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB',
  ]) assert.equal(pushEndpoint(ok), ok);
  for (const bad of [
    'http://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x',
    'https://evilpush.apple.com/x', 'https://push.apple.com.evil.test/x', 'https://169.254.169.254/latest',
    'https://localhost/x', 'not a url', 'https://FCM.googleapis.com/x', 42, undefined,
    'https://fcm.googleapis.com/' + 'a'.repeat(1100),
  ]) assert.throws(() => pushEndpoint(bad), { code: 'invalid_push_endpoint' }, String(bad));
});

test('the VAPID token is an ES256 JWT for the push service origin, signed by the configured key', () => {
  const config = testPushConfig();
  const header = vapidAuthorization(config, 'https://fcm.googleapis.com/fcm/send/abc', 1_000_000);
  const [, token, key] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, config.publicKey);
  const [h, p, s] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.deepEqual(claims, { aud: 'https://fcm.googleapis.com', exp: 1_000_000 + 12 * 3600, sub: SUBJECT });
  const raw = Buffer.from(config.publicKey, 'base64url');
  const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
    x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(h + '.' + p), { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(s, 'base64url')));
});

test('sendPush posts an empty, content-free push and reports the status', async () => {
  const config = testPushConfig();
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 201 });
  };
  assert.equal(await sendPush(config, 'https://fcm.googleapis.com/fcm/send/abc', fakeFetch), 201);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://fcm.googleapis.com/fcm/send/abc');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.body, undefined);
  assert.equal(init.headers['Content-Length'], '0');
  assert.equal(init.headers.Urgency, 'high');
  assert.match(init.headers.Authorization, /^vapid t=/);
  assert.equal(await sendPush(config, 'https://fcm.googleapis.com/x', async () => { throw new TypeError('down'); }), 0);
});
