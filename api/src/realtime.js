import pg from 'pg';
import { Server } from 'socket.io';
import { NOTIFY_DEVICE, NOTIFY_MAILBOX } from './db.js';
import { cookieToken } from './http-kit.js';

const REVALIDATE_MS = 60_000;
const RELISTEN_MS = 2_000;
const room = deviceId => 'device:' + deviceId;

/**
 * Socket.IO carries hints only ('mailbox', 'receipt', 'signal', 'device', 'revoked'); clients fetch content over HTTPS.
 * Every replica LISTENs on Postgres, so a NOTIFY from any replica's committed transaction reaches the right socket.
 */
export function attachRealtime(httpServer, { settings, sessions, listenConfig, log }) {
  const sessionCookie = (settings.secure ? '__Host-' : '') + 'whispr_session';
  const io = new Server(httpServer, {
    path: '/socket.io', transports: ['websocket'], serveClient: false, maxHttpBufferSize: 1024,
    cors: { origin: settings.webOrigin, credentials: true },
    allowRequest: (req, callback) => callback(null, req.headers.origin === settings.webOrigin),
  });

  io.use(async (socket, next) => {
    try {
      const session = await sessions.session(cookieToken(socket.request.headers.cookie, sessionCookie));
      if (!session?.deviceId || session.deviceStatus === 'revoked') return next(new Error('unauthorized'));
      socket.data = { tokenHash: session.tokenHash, deviceId: session.deviceId };
      socket.join(room(session.deviceId));
      return next();
    } catch {
      return next(new Error('unavailable'));
    }
  });
  // Clients never send events; anything received is ignored.
  io.on('connection', socket => socket.onAny(() => {}));

  const dispatch = ({ channel, payload }) => {
    const [deviceId, kind] = String(payload).split(':');
    if (!/^[0-9a-f-]{36}$/.test(deviceId)) return;
    if (channel === NOTIFY_DEVICE && kind === 'revoked') {
      io.to(room(deviceId)).emit('revoked');
      io.in(room(deviceId)).disconnectSockets(true);
      return;
    }
    const event = channel === NOTIFY_DEVICE ? 'device' : ['receipt', 'signal'].includes(kind) ? kind : 'mailbox';
    io.to(room(deviceId)).emit(event);
  };
  const listener = listen(listenConfig, dispatch, log);

  // Sessions can be revoked (logout) or expire while a socket stays open.
  const revalidate = setInterval(async () => {
    const sockets = [...io.of('/').sockets.values()];
    if (!sockets.length) return;
    try {
      const valid = await sessions.validHashes([...new Set(sockets.map(s => s.data.tokenHash))]);
      for (const socket of sockets) if (!valid.has(socket.data.tokenHash)) socket.disconnect(true);
    } catch {
      log.warn('socket_revalidate_failed', {});
    }
  }, REVALIDATE_MS);
  revalidate.unref();

  return {
    io,
    async close() {
      clearInterval(revalidate);
      await listener.close();
      await new Promise(resolve => io.close(() => resolve()));
    },
  };
}

function listen(config, dispatch, log) {
  let client;
  let closed = false;
  let timer;
  async function connect() {
    if (closed) return;
    client = new pg.Client(config);
    client.on('notification', dispatch);
    client.on('error', () => schedule());
    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_MAILBOX}; LISTEN ${NOTIFY_DEVICE}`);
    } catch {
      log.warn('notify_listener_unavailable', {});
      schedule();
    }
  }
  function schedule() {
    if (closed || timer) return;
    client?.end().catch(() => {});
    timer = setTimeout(() => { timer = undefined; connect(); }, RELISTEN_MS);
    timer.unref();
  }
  connect();
  return {
    async close() {
      closed = true;
      clearTimeout(timer);
      await client?.end().catch(() => {});
    },
  };
}
