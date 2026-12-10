import pg from 'pg';
import { createApp } from './app.js';
import { iceConfig } from './calls.js';
import { databaseConfig, poolSize, serverConfig } from './config.js';
import { authConfig, googleOidc } from './google-oidc.js';
import { logger } from './log.js';
import { pushConfig } from './push.js';
import { migrations } from './schema.js';
import { storageConfig } from './storage.js';

const SHUTDOWN_DEADLINE_MS = 10_000;
const log = logger();

try {
  const listen = serverConfig(process.env);
  const settings = authConfig(process.env);
  const expectedMigrations = await migrations();
  const runtime = databaseConfig(process.env, 'runtime');
  const pool = new pg.Pool({ ...runtime, max: poolSize(process.env), query_timeout: 2000, statement_timeout: 1500 });
  pool.on('error', () => log.warn('idle_db_connection_failed'));
  const provider = googleOidc(settings ?? {}, { issuer: settings?.issuer, allowHttp: settings?.issuer?.startsWith('http:') });
  const push = pushConfig(process.env);
  if (!push) log.info('push_disabled');
  const media = storageConfig(process.env);
  if (!media) log.info('media_disabled');
  const ice = iceConfig(process.env);
  if (!ice?.turn.length) log.info('turn_disabled');
  const app = createApp({ pool, settings, provider, expectedMigrations, listenConfig: runtime, log, push, media, ice });

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    app.drain();
    const deadline = setTimeout(() => {
      app.server.closeAllConnections();
      log.error('shutdown_deadline_exceeded');
      process.exit(1);
    }, SHUTDOWN_DEADLINE_MS);
    app.close().finally(() => app.server.close(async () => {
      try { await pool.end(); } catch { process.exitCode = 1; }
      clearTimeout(deadline);
    }));
    app.server.closeIdleConnections();
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
  app.server.on('error', () => {
    log.error('listen_failed');
    process.exitCode = 1;
    shutdown();
  });
  app.server.listen(listen, () => log.info('listening', { port: listen.port }));
} catch (error) {
  // Configuration messages name the missing/invalid setting but never echo its value.
  log.error('configuration_failed', { reason: error instanceof Error ? error.message : 'unknown' });
  process.exitCode = 1;
}
