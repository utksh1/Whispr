import { randomBytes } from 'node:crypto';
import { FLOW_SECONDS, SESSION_SECONDS } from './auth-store.js';
import { CALLBACK } from './google-oidc.js';

const randomToken = () => randomBytes(32).toString('base64url');
const paths = {
  '/auth/google': 'GET',
  [CALLBACK]: 'GET',
  '/auth/session': 'GET',
  '/auth/logout': 'POST',
};

function cookieToken(header, name) {
  const found = (header ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(name + '='));
  if (found.length !== 1) return null;
  const value = found[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function authHttp({ settings, provider, store }) {
  const prefix = settings.secure ? '__Host-' : '';
  const flowName = prefix + 'whispr_oidc';
  const sessionName = prefix + 'whispr_session';
  const cookie = (name, token, seconds) =>
    name + '=' + token + '; Max-Age=' + seconds + '; Path=/; HttpOnly; SameSite=Lax' +
    (settings.secure ? '; Secure' : '');

  return async function authRequest(req, res) {
    const target = req.url;
    const path = target?.split('?', 1)[0];
    if (!Object.hasOwn(paths, path)) return false;
    const origin = req.headers.origin;
    const originAllowed = origin === settings.webOrigin;
    const browserApi = path === '/auth/session' || path === '/auth/logout';
    const headers = {
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      ...(browserApi ? { Vary: 'Origin' } : {}),
      ...(browserApi && originAllowed ? {
        'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
      } : {}),
    };
    function send(code, body, extra = {}) {
      res.writeHead(code, { ...headers, ...extra,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      });
      res.end(body ? JSON.stringify(body) : undefined);
      return true;
    }
    if (browserApi && origin !== undefined && !originAllowed) return send(403, { error: 'origin_denied' });
    if (browserApi && req.method === 'OPTIONS') {
      if (!originAllowed || req.headers['access-control-request-method'] !== paths[path]) {
        return send(403, { error: 'preflight_denied' });
      }
      return send(204, null, {
        'Access-Control-Allow-Methods': paths[path],
        ...(path === '/auth/logout' ? { 'Access-Control-Allow-Headers': 'X-Whispr-CSRF' } : {}),
      });
    }
    if (req.method !== paths[path]) return send(405, { error: 'method_not_allowed' }, { Allow: paths[path] });

    const session = cookieToken(req.headers.cookie, sessionName);
    try {
      if (path === '/auth/google') {
        // Top-level browser redirects normally omit Origin. Explicit origins must be ours.
        if (origin !== undefined && !originAllowed) return send(403, { error: 'origin_denied' });
        const flow = await provider.authorize();
        const token = randomToken();
        await store.beginFlow(token, flow);
        return send(303, null, { Location: flow.url, 'Set-Cookie': cookie(flowName, token, FLOW_SECONDS) });
      }
      if (path === CALLBACK) {
        const search = target.includes('?') ? target.slice(target.indexOf('?')) : '';
        const query = new URLSearchParams(search);
        const token = cookieToken(req.headers.cookie, flowName);
        const [state, ...extraStates] = query.getAll('state');
        if (!token || !state || extraStates.length) return send(400, { error: 'invalid_oauth_flow' });
        const flow = await store.takeFlow(token, state);
        if (!flow) return send(400, { error: 'invalid_oauth_flow' });
        const clear = cookie(flowName, '', 0);
        let identity;
        try { identity = await provider.redeem(search, flow); }
        catch { return send(400, { error: 'invalid_oauth_response' }, { 'Set-Cookie': clear }); }
        const newSession = randomToken();
        await store.createSession(identity, newSession, session);
        return send(303, null, { Location: settings.webOrigin + '/',
          'Set-Cookie': [clear, cookie(sessionName, newSession, SESSION_SECONDS)] });
      }
      if (path === '/auth/logout') {
        if (!originAllowed || req.headers['x-whispr-csrf'] !== '1') {
          return send(403, { error: 'csrf_denied' });
        }
        await store.revoke(session);
        return send(204, null, { 'Set-Cookie': cookie(sessionName, '', 0) });
      }
      const user = await store.session(session);
      return user ? send(200, { user }) : send(401, { error: 'not_signed_in' });
    } catch {
      return send(503, { error: 'auth_unavailable' });
    }
  };
}
