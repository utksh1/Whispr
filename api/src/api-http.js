import { HttpError, cookieToken, readJson, sendJson } from './http-kit.js';
import { ProtocolError } from './protocol.js';

const CSRF_HEADER = 'x-whispr-csrf';
const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE']);
const AUTH_LEVELS = ['session', 'device', 'active'];

/**
 * Router for /v1. Each route declares { method, path: RegExp, auth, handler }.
 * auth: 'session' (signed in), 'device' (session bound to a non-revoked device) or 'active'.
 */
export function apiHttp({ settings, routes, sessions, limiter, log }) {
  const sessionCookie = (settings.secure ? '__Host-' : '') + 'whispr_session';
  for (const route of routes) {
    if (!AUTH_LEVELS.includes(route.auth)) throw new Error('Route auth level missing for ' + route.path);
  }

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://whispr.invalid');
    if (!url.pathname.startsWith('/v1/')) return false;
    const started = performance.now();
    const origin = req.headers.origin;
    const cors = origin === settings.webOrigin
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' }
      : { Vary: 'Origin' };
    let route;
    let status = 500;
    try {
      if (origin !== undefined && origin !== settings.webOrigin) throw new HttpError(403, 'origin_denied');
      const candidates = routes.filter(r => r.path.test(url.pathname));
      if (!candidates.length) throw new HttpError(404, 'not_found');
      if (req.method === 'OPTIONS') return preflight(req, res, candidates, cors);
      route = candidates.find(r => r.method === req.method);
      if (!route) throw new HttpError(405, 'method_not_allowed');
      if (WRITE_METHODS.has(req.method) &&
          (origin !== settings.webOrigin || req.headers[CSRF_HEADER] !== '1')) {
        throw new HttpError(403, 'csrf_denied');
      }
      const session = await requireSession(req, route.auth);
      if (!limiter.take('acct:' + session.accountId, 600, 120) ||
          (route.limit && !limiter.take(route.limit.key + ':' + session.accountId, route.limit.perMinute))) {
        throw new HttpError(429, 'rate_limited');
      }
      const body = req.method === 'POST' || req.method === 'PUT' ? await readJson(req) : undefined;
      const params = url.pathname.match(route.path).groups ?? {};
      const result = await route.handler({ session, params, query: url.searchParams, body });
      status = result?.status ?? 200;
      sendJson(res, status, result?.body, cors);
    } catch (error) {
      status = respondError(res, error, cors, log);
    } finally {
      log.request({ method: req.method, route: route?.name ?? 'unmatched', status,
        ms: Math.round(performance.now() - started) });
    }
    return true;
  };

  async function requireSession(req, level) {
    const session = await sessions.session(cookieToken(req.headers.cookie, sessionCookie));
    if (!session) throw new HttpError(401, 'not_signed_in');
    if (level === 'session') return session;
    if (!session.deviceId) throw new HttpError(403, 'device_required');
    if (level === 'active' && session.deviceStatus !== 'active') throw new HttpError(403, 'device_not_active');
    return session;
  }
}

function preflight(req, res, candidates, cors) {
  const methods = candidates.map(r => r.method);
  if (!cors['Access-Control-Allow-Origin'] || !methods.includes(req.headers['access-control-request-method'])) {
    throw new HttpError(403, 'preflight_denied');
  }
  sendJson(res, 204, undefined, { ...cors, 'Access-Control-Allow-Methods': methods.join(', '),
    'Access-Control-Allow-Headers': 'Content-Type, X-Whispr-CSRF', 'Access-Control-Max-Age': '600' });
  return true;
}

function respondError(res, error, cors, log) {
  if (error instanceof HttpError) {
    sendJson(res, error.status, { error: error.code, ...(error.details ?? {}) }, cors);
    return error.status;
  }
  if (error instanceof ProtocolError) {
    sendJson(res, 400, { error: error.code }, cors);
    return 400;
  }
  log.error('request_failed', { code: /^[A-Z0-9]{5}$/.test(error?.code ?? '') ? error.code : 'internal' });
  sendJson(res, 500, { error: 'internal' }, cors);
  return 500;
}
