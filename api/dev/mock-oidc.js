// Local-only OpenID Connect provider for development, E2E and load tests: lets you sign in to a
// local Whispr as any test subject without Google. It refuses to run with NODE_ENV=production and
// binds to loopback. Point the API at it with OIDC_ISSUER=http://127.0.0.1:9090 (non-production only).
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';

if (process.env.NODE_ENV === 'production') {
  process.stderr.write('mock-oidc must never run in production\n');
  process.exit(1);
}

const port = Number(process.env.MOCK_OIDC_PORT ?? 9090);
const issuer = `http://127.0.0.1:${port}`;
const clientId = process.env.GOOGLE_CLIENT_ID ?? 'whispr-local';
const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? 'whispr-local-secret';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'mock-1', alg: 'RS256', use: 'sig' };
const codes = new Map();
const CODE_TTL_MS = 60_000;

const b64u = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function idToken({ subject, nonce }) {
  const now = Math.floor(Date.now() / 1000);
  const input = b64u({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' }) + '.' +
    b64u({ iss: issuer, sub: subject, aud: clientId, iat: now, exp: now + 300, nonce });
  return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
}

async function form(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) throw new Error('too large');
  }
  return new URLSearchParams(raw);
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function loginPage(res, query) {
  const hidden = [...query].map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`).join('');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><title>Mock sign-in</title><main style="font:16px system-ui;max-width:24rem;margin:4rem auto">
<h1>Mock identity provider</h1><p>Local development only. Pick any subject; the same subject is the same account.</p>
<form method="post" action="/authorize">${hidden}<label>Subject <input name="subject" required autofocus
pattern="[A-Za-z0-9_.@-]{1,64}"></label> <button>Sign in</button></form></main>`);
}

function authorize(res, params) {
  const subject = params.get('subject');
  if (params.get('client_id') !== clientId || params.get('code_challenge_method') !== 'S256' ||
      !/^[A-Za-z0-9_.@-]{1,64}$/.test(subject ?? '')) return json(res, 400, { error: 'invalid_request' });
  const code = randomBytes(24).toString('base64url');
  codes.set(code, { subject, nonce: params.get('nonce'), challenge: params.get('code_challenge'),
    redirectUri: params.get('redirect_uri'), expires: Date.now() + CODE_TTL_MS });
  const target = new URL(params.get('redirect_uri'));
  target.searchParams.set('code', code);
  target.searchParams.set('state', params.get('state'));
  res.writeHead(303, { location: target.href });
  return res.end();
}

function token(res, q) {
  const grant = codes.get(q.get('code'));
  codes.delete(q.get('code'));
  const verifier = q.get('code_verifier') ?? '';
  if (!grant || grant.expires < Date.now() || q.get('client_id') !== clientId ||
      q.get('client_secret') !== clientSecret || q.get('redirect_uri') !== grant.redirectUri ||
      createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) {
    return json(res, 400, { error: 'invalid_grant' });
  }
  return json(res, 200, { token_type: 'Bearer', access_token: randomBytes(16).toString('base64url'),
    expires_in: 300, id_token: idToken(grant) });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, issuer);
  try {
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, { issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/jwks', response_types_supported: ['code'], subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'] });
    }
    if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
    if (url.pathname === '/authorize' && req.method === 'GET') {
      return url.searchParams.has('subject') ? authorize(res, url.searchParams) : loginPage(res, url.searchParams);
    }
    if (url.pathname === '/authorize' && req.method === 'POST') return authorize(res, await form(req));
    if (url.pathname === '/token' && req.method === 'POST') return token(res, await form(req));
    return json(res, 404, { error: 'not_found' });
  } catch {
    return json(res, 400, { error: 'invalid_request' });
  }
});
server.listen(port, '127.0.0.1', () => process.stdout.write(`mock-oidc listening on ${issuer}\n`));
