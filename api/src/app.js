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
 * Assembles the Whispr API: health, /auth (OIDC), /v1 (JSON) and /socket.io (hints).
 * `listenConfig` is a direct (non-pooled) Postgres connection used for LISTEN.
 * `push` is the optional Web Push (VAPID) configuration from pushConfig(); null disables push.
 * `media` is the optional object storage configuration from storageConfig(); null disables attachments.
 * `ice` is the optional STUN/TURN configuration from iceConfig(); null means direct connections only.
 */
export function createApp({ pool, settings, provider, expectedMigrations, listenConfig, log, sweep = true,
  push = null, media = null, ice = null }) {
  if (!settings) throw new Error('Google sign-in must be configured (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ' +
    'WHISPR_API_ORIGIN, WHISPR_WEB_ORIGIN)');
  const sessions = authStore(pool);
  const storage = media ? objectStorage(media) : null;
  const auth = authHttp({ settings, provider, store: sessions });
  const api = apiHttp({
    settings, sessions, log, limiter: rateLimiter(),
    routes: v1Routes({ profiles: profileService(pool), devices: deviceService(pool),
      mailbox: mailboxService(pool, { push: Boolean(push) }), push: pushService(pool, push),
      history: historyService(pool), media: mediaService(pool, storage), calls: callService(pool, ice) }),
  });
  const { server, drain } = healthServer(async () => {
    const { rows: [result] } = await pool.query(readReadiness);
    if (!result.schema_usable || !result.grants_usable) throw new Error('Application schema is unavailable');
    checkHistory(result.history, expectedMigrations);
  }, async (req, res) => (await auth(req, res)) || api(req, res));
  const realtime = attachRealtime(server, { settings, sessions, listenConfig, log });
  const stopSweeper = sweep ? startSweeper(pool, log, { storage }) : () => {};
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
