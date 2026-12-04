import pg from 'pg';
import { databaseConfig, serverConfig } from './config.js';
import { migrations, readReadiness, checkHistory } from './schema.js';
import { healthServer } from './http.js';
import { authConfig, googleOidc } from './google-oidc.js';
import { authHttp } from './auth-http.js';
import { authStore } from './auth-store.js';

try {
  const listen = serverConfig(process.env);
  const settings = authConfig(process.env);
  const expected = await migrations();
  const pool = new pg.Pool({
    ...databaseConfig(process.env, 'runtime'), max: 4, query_timeout: 2000, statement_timeout: 1500,
  });
  pool.on('error', () => console.warn('Idle database connection failed'));
  const auth = settings && authHttp({ settings, provider: googleOidc(settings), store: authStore(pool) });
  const { server, drain } = healthServer(async () => {
    const { rows: [result] } = await pool.query(readReadiness);
    if (!result.schema_usable || (settings && !result.auth_tables_usable)) {
      throw new Error('Application schema is unavailable');
    }
    checkHistory(result.history, expected);
  }, auth || undefined);
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    drain();
    const deadline = setTimeout(() => {
      server.closeAllConnections();
      console.error('Shutdown deadline exceeded');
      process.exit(1);
    }, 10_000);
    server.close(async () => {
      try { await pool.end(); } catch { process.exitCode = 1; }
      clearTimeout(deadline);
    });
    server.closeIdleConnections();
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
  server.on('error', () => {
    console.error('Portable API could not listen');
    process.exitCode = 1;
    shutdown();
  });
  server.listen(listen, () => console.log('Whispr portable API listening'));
} catch (error) {
  console.error('Portable API configuration failed');
  process.exitCode = 1;
}
