import { apiHttp } from './api-http.js';
import { authHttp } from './auth-http.js';
import { authStore } from './auth-store.js';
import { callService } from './calls.js';
import { deviceService } from './devices.js';
import { historyService } from './history.js';
import { healthServer } from './http.js';
import { mailboxService } from './mailbox.js';
import { mediaService } from './media.js';
import { profileService } from './profiles.js';
import { pushService, startPushDispatcher } from './push.js';
import { rateLimiter } from './rate-limit.js';
import { attachRealtime } from './realtime.js';
import { v1Routes } from './routes.js';
import { checkHistory, readReadiness } from './schema.js';
import { objectStorage } from './storage.js';
import { startSweeper } from './sweeper.js';

/**
 * The request handling shared by the long-running server and serverless hosting: /auth (OIDC) and
 * /v1 (JSON). Returns { storage, handle(req, res) → handled?, isReady() } (isReady throws when not ready).
 */
export function createHandler({ pool, settings, provider, expectedMigrations, log, push = null, media = null, ice = null,
  hints = true }) {
  if (!settings) throw new Error('Google sign-in must be configured (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ' +
    'WHISPR_API_ORIGIN, WHISPR_WEB_ORIGIN)');
  const sessions = authStore(pool);
  const storage = media ? objectStorage(media) : null;
  const auth = authHttp({ settings, provider, store: sessions });
  const api = apiHttp({
    settings, sessions, log, limiter: rateLimiter(),
    routes: v1Routes({ profiles: profileService(pool), devices: deviceService(pool),
      mailbox: mailboxService(pool, { push: Boolean(push), hints }), push: pushService(pool, push),
      history: historyService(pool), media: mediaService(pool, storage), calls: callService(pool, ice, { hints }) }),
  });
  return {
    sessions,
    storage,
    handle: async (req, res) => (await auth(req, res)) || api(req, res),
    async isReady() {
      const { rows: [result] } = await pool.query(readReadiness);
      if (!result.schema_usable || !result.grants_usable) throw new Error('Application schema is unavailable');
      checkHistory(result.history, expectedMigrations);
    },
  };
}

/**
 * Assembles the long-running Whispr API: health, /auth, /v1 and /socket.io (hints), with the sweeper and
 * push dispatcher. `listenConfig` is a direct (non-pooled) Postgres connection used for LISTEN.
 * `push` is the optional Web Push (VAPID) configuration from pushConfig(); null disables push.
 * `media` is the optional object storage configuration from storageConfig(); null disables attachments.
 * `ice` is the optional STUN/TURN configuration from iceConfig(); null means direct connections only.
 */
export function createApp({ pool, settings, provider, expectedMigrations, listenConfig, log, sweep = true,
  push = null, media = null, ice = null }) {
  const handler = createHandler({ pool, settings, provider, expectedMigrations, log, push, media, ice });
  const { server, drain } = healthServer(handler.isReady, handler.handle);
  const realtime = attachRealtime(server, { settings, sessions: handler.sessions, listenConfig, log });
  const stopSweeper = sweep ? startSweeper(pool, log, { storage: handler.storage }) : () => {};
  const stopPush = sweep && push ? startPushDispatcher(pool, push, log) : async () => {};

  return {
    server,
    drain,
    async close() {
      stopSweeper();
      await stopPush();
      await realtime.close();
    },
  };
}
