import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { authConfig, googleOidc } from '../src/google-oidc.js';
import { authHttp } from '../src/auth-http.js';
import { healthServer } from '../src/http.js';

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('auth configuration is opt-in and rejects unsafe production origins', () => {
  const env = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret',
    WHISPR_WEB_ORIGIN: 'https://app.example', WHISPR_API_ORIGIN: 'https://api.example', NODE_ENV: 'production' };
  assert.equal(authConfig({}), null);
  assert.throws(() => authConfig({ GOOGLE_CLIENT_ID: 'id' }));
  assert.throws(() => authConfig({ ...env, WHISPR_API_ORIGIN: 'http://localhost:8080' }));
  assert.throws(() => authConfig({ ...env, WHISPR_WEB_ORIGIN: 'https://app.example/path' }));
  assert.equal(authConfig(env).redirectUri, 'https://api.example/auth/google/callback');
});

test('mock OIDC verifies signed tokens, state, nonce and PKCE, and supports revocable browser sessions',
  { timeout: 15000 }, async t => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
    const codes = new Map();
    const flows = new Map();
    const sessions = new Map();
    const identities = new Map();
    const settings = authConfig({ NODE_ENV: 'production', GOOGLE_CLIENT_ID: 'mock-client',
      GOOGLE_CLIENT_SECRET: 'mock-secret', WHISPR_API_ORIGIN: 'https://api.example',
      WHISPR_WEB_ORIGIN: 'https://app.example' });
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const fixture = createServer(async (req, res) => {
      function send(status, payload) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      }
      if (req.url === '/.well-known/openid-configuration') return send(200, {
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/jwks', response_types_supported: ['code'], subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'], code_challenge_methods_supported: ['S256'],
      });
      if (req.url === '/jwks') return send(200, { keys: [jwk] });
      if (req.url !== '/token') return send(404, {});
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const q = new URLSearchParams(raw);
      const fixture = codes.get(q.get('code'));
      if (!fixture || q.get('client_id') !== settings.clientId || q.get('client_secret') !== settings.clientSecret ||
          q.get('grant_type') !== 'authorization_code' || q.get('redirect_uri') !== settings.redirectUri ||
          !q.get('code_verifier') ||
          createHash('sha256').update(q.get('code_verifier')).digest('base64url') !== fixture.challenge) {
        return send(400, { error: 'invalid_grant' });
      }
      codes.delete(q.get('code'));
      const now = Math.floor(Date.now() / 1000);
      const input = encode({ alg: 'RS256', kid: jwk.kid }) + '.' +
        encode({ iss: issuer, sub: fixture.subject, aud: fixture.audience ?? settings.clientId, iat: now - 60, exp: fixture.expired ? now - 45 : now + 60,
          nonce: fixture.nonce, email: 'one-address@example.test' });
      const signature = sign('RSA-SHA256', Buffer.from(input), privateKey);
      if (fixture.badSignature) signature[0] ^= 1;
      return send(200, { token_type: 'Bearer', access_token: 'test-access', expires_in: 60,
        id_token: input + '.' + signature.toString('base64url') });
    });
    const issuer = await listen(fixture, t);
    const provider = googleOidc(settings, { issuer, allowHttp: true });
    const store = {
      async beginFlow(token, flow) { flows.set(token, flow); },
      async takeFlow(token, state) {
        const flow = flows.get(token);
        if (flow?.state !== state) return null;
        flows.delete(token);
        return flow;
      },
      async createSession(identity, token, oldToken) {
        const key = identity.issuer + ':' + identity.subject;
        if (!identities.has(key)) identities.set(key, 'user-' + identities.size);
        if (oldToken) sessions.delete(oldToken);
        sessions.set(token, { accountId: identities.get(key), tokenHash: 'hash-' + token.slice(0, 4) });
      },
      async session(token) { return sessions.get(token); },
      async revoke(token) { sessions.delete(token); },
    };
    const { server } = healthServer(async () => {}, authHttp({ settings, provider, store }));
    const api = await listen(server, t);
    const call = (path, options) => fetch(api + path, { redirect: 'manual', ...options });
    const pair = response => response.headers.getSetCookie().at(-1).split(';', 1)[0];
    async function begin(code, changes = {}) {
      const start = await call('/auth/google');
      assert.equal(start.status, 303);
      assert.match(start.headers.get('set-cookie'), /^__Host-whispr_oidc=.*HttpOnly; SameSite=Lax; Secure$/);
      const q = new URL(start.headers.get('location')).searchParams;
      assert.equal(q.get('code_challenge_method'), 'S256');
      codes.set(code, { challenge: q.get('code_challenge'), subject: 'first-id',
        nonce: q.get('nonce'), ...changes });
      return { cookie: pair(start), state: q.get('state'), path: '/auth/google/callback?code=' + code };
    }
    const login = await begin('first');
    const wrong = await call(login.path + '&state=invalid', { headers: { cookie: login.cookie } });
    assert.equal(wrong.status, 400);
    const done = await call(login.path + '&state=' + login.state, { headers: { cookie: login.cookie } });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), settings.webOrigin + '/app');
    assert.match(done.headers.getSetCookie().at(-1), /^__Host-whispr_session=.*HttpOnly; SameSite=Lax; Secure$/);
    const session = pair(done);
    assert.equal((await call(login.path + '&state=' + login.state, { headers: { cookie: login.cookie } })).status, 400);
    const current = await call('/auth/session', { headers: { cookie: session, Origin: settings.webOrigin } });
    assert.equal(current.status, 200);
    assert.equal(current.headers.get('access-control-allow-origin'), settings.webOrigin);
    assert.deepEqual(await current.json(), { user: { id: 'user-0' } });
    assert.equal((await call('/auth/session', { headers: { cookie: session, Origin: 'https://other.test' } })).status, 403);
    for (const [code, changes] of [['bad-nonce', { nonce: 'other' }], ['bad-signature', { badSignature: true }],
      ['bad-audience', { audience: 'wrong-client' }], ['expired-token', { expired: true }]]) {
      const bad = await begin(code, changes);
      assert.equal((await call(bad.path + '&state=' + bad.state, { headers: { cookie: bad.cookie } })).status, 400);
    }
    const sameEmail = await begin('second', { subject: 'different-id' });
    const second = await call(sameEmail.path + '&state=' + sameEmail.state,
      { headers: { cookie: sameEmail.cookie + '; ' + session } });
    assert.equal(second.status, 303);
    const secondSession = pair(second);
    assert.deepEqual(await (await call('/auth/session', { headers: { cookie: secondSession } })).json(),
      { user: { id: 'user-1' } });
    assert.equal((await call('/auth/session', { headers: { cookie: session } })).status, 401);
    for (const origin of [undefined, 'https://other.test']) {
      assert.equal((await call('/auth/logout', { method: 'POST',
        headers: { cookie: secondSession, 'X-Whispr-CSRF': '1', ...(origin ? { Origin: origin } : {}) } })).status, 403);
    }
    assert.equal((await call('/auth/logout', { method: 'POST',
      headers: { cookie: secondSession, Origin: settings.webOrigin } })).status, 403);
    const preflight = await call('/auth/logout', { method: 'OPTIONS',
      headers: { Origin: settings.webOrigin, 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'X-Whispr-CSRF' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'X-Whispr-CSRF');
    const revoked = await call('/auth/logout', { method: 'POST',
      headers: { cookie: secondSession, Origin: settings.webOrigin, 'X-Whispr-CSRF': '1' } });
    assert.equal(revoked.status, 204);
    assert.equal((await call('/auth/session', { headers: { cookie: secondSession } })).status, 401);
  });
