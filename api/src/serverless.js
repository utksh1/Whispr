import { timingSafeEqual } from 'node:crypto';
import pg from 'pg';
import { createHandler } from './app.js';
import { iceConfig } from './calls.js';
import { databaseConfig } from './config.js';
import { authConfig, googleOidc } from './google-oidc.js';
import { logger } from './log.js';
import { sweepMedia } from './media.js';
import { migrations } from './schema.js';
import { storageConfig } from './storage.js';
import { drainSweep } from './sweeper.js';

/**
 * Serverless hosting (e.g. Vercel functions). One instance serves many requests while it is warm, so the
 * pool and handler are built once. There is no Socket.IO, LISTEN or background loop here: clients poll
 * (they fall back to it when the socket cannot connect), and a scheduled request runs the cleanup.
 * Push is off in this mode: its dispatcher needs a process that keeps running.
 */
const POOL_MAX = 3;
// A new connection costs a TLS handshake (several round-trips); keep it across the 20 s hidden-tab poll.
const IDLE_MS = 60_000;
// The scheduled cleanup runs once a day: drain backlog for up to this long, inside the 30 s function limit.
const SWEEP_BUDGET_MS = 18_000;
const log = logger();
let ready;

function build() {
  const env = process.env;
  let settings = null;
  try {
    settings = authConfig(env);
  } catch (error) {
    log.error('sign_in_not_configured', { reason: error instanceof Error ? error.message : 'unknown' });
  }
  const pool = new pg.Pool({ ...databaseConfig(env, 'runtime'), max: POOL_MAX, idleTimeoutMillis: IDLE_MS,
    query_timeout: 5000, statement_timeout: 4000 });
  pool.on('error', () => log.warn('idle_db_connection_failed'));
  const provider = googleOidc(settings ?? {}, { issuer: settings?.issuer, allowHttp: false });
  return migrations().then(expectedMigrations => ({
    pool,
    // Without Google sign-in only the health checks answer, so the database link can be checked first.
    handler: settings && createHandler({ pool, settings, provider, expectedMigrations, log, media: storageConfig(env),
      ice: iceConfig(env), hints: false }),
  }));
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** True when the request carries `Authorization: Bearer <CRON_SECRET>` (Vercel Cron sends it). */
function cronAuthorized(req) {
  const secret = process.env.CRON_SECRET ?? '';
  const given = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return secret.length >= 16 && given.length === expected.length && timingSafeEqual(given, expected);
}

export default async function handle(req, res) {
  let app;
  try {
    ready ??= build();
    app = await ready;
  } catch (error) {
    ready = undefined;
    log.error('configuration_failed', { reason: error instanceof Error ? error.message : 'unknown' });
    return json(res, 503, { error: 'unavailable' });
  }
  const path = new URL(req.url, 'http://whispr.invalid').pathname;
  if (path === '/livez') return json(res, 200, { status: 'alive' });
  if (path === '/readyz') {
    if (!app.handler) {
      const database = await app.pool.query('SELECT 1').then(() => 'reachable', () => 'unreachable');
      return json(res, 503, { status: 'not_ready', reason: 'google_sign_in_not_configured', database });
    }
    return app.handler.isReady().then(() => json(res, 200, { status: 'ready' }), () => json(res, 503, { status: 'not_ready' }));
  }
  if (!app.handler) return json(res, 503, { error: 'sign_in_not_configured' });
  if (path === '/internal/sweep') {
    if (!cronAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
    const result = await drainSweep(app.pool, { budgetMs: SWEEP_BUDGET_MS });
    const media = await sweepMedia(app.pool, app.handler.storage).catch(() => ({ deleted: 0, failed: -1 }));
    log.info('sweep', { ...result, media: media.deleted });
    if (result.backlog) log.warn('sweep_backlog', { passes: result.passes });
    return json(res, 200, { ...result, media });
  }
  if (await app.handler.handle(req, res)) return;
  return json(res, 404, { error: 'not_found' });
}
