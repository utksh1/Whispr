// Synthetic load baseline for issue #37: one API process + one PostgreSQL.
// Usage (throwaway DB): scripts/with-test-db.sh node load/run.js [--users 50] [--messages 10] [--offline 5]
// Prints a JSON report; see Docs/SCALABILITY_BASELINE.md for interpretation and thresholds.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { io } from 'socket.io-client';
import { databaseConfig } from '../src/config.js';
import { TestDevice } from '../test/support/device.js';
import { client, migrate } from '../test/support/harness.js';

const WEB_ORIGIN = 'http://localhost:3000';
const { values: opts } = parseArgs({ options: {
  users: { type: 'string', default: '50' }, messages: { type: 'string', default: '10' },
  offline: { type: 'string', default: '5' }, concurrency: { type: 'string', default: '32' },
} });
const USERS = Number(opts.users);
const MESSAGES = Number(opts.messages);
const OFFLINE = Number(opts.offline);
const CONCURRENCY = Number(opts.concurrency);

const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise(r => s.close(r));
  return port;
};
const percentile = (xs, p) => {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)]);
};
const stats = xs => ({ n: xs.length, p50: percentile(xs, 50), p95: percentile(xs, 95), p99: percentile(xs, 99),
  max: xs.length ? Math.round(Math.max(...xs)) : null });

async function pool(items, limit, fn) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i], i); }
  }));
  return results;
}

async function waitFor(url) {
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(url).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('not ready: ' + url);
}

/** Real OIDC round trip through dev/mock-oidc.js. */
async function signIn(base, subject) {
  const start = await fetch(base + '/auth/google', { redirect: 'manual' });
  const flowCookie = start.headers.getSetCookie()[0].split(';', 1)[0];
  const authorizeUrl = new URL(start.headers.get('location'));
  authorizeUrl.searchParams.set('subject', subject);
  const idp = await fetch(authorizeUrl, { redirect: 'manual' });
  const done = await fetch(idp.headers.get('location'), { redirect: 'manual', headers: { cookie: flowCookie } });
  if (done.status !== 303) throw new Error('sign-in failed ' + done.status);
  return client(base, done.headers.getSetCookie().at(-1).split(';', 1)[0]);
}

class LoadDevice extends TestDevice {
  #cache = new Map();
  async verifiedDevices(accountId, identityKey) {
    if (identityKey) return super.verifiedDevices(accountId, identityKey);
    if (!this.#cache.has(accountId)) this.#cache.set(accountId, super.verifiedDevices(accountId));
    return this.#cache.get(accountId);
  }
}

async function start() {
  const [apiPort, idpPort] = await Promise.all([freePort(), freePort()]);
  const base = 'http://127.0.0.1:' + apiPort;
  const env = { ...process.env, PORT: String(apiPort), HOST: '127.0.0.1', MOCK_OIDC_PORT: String(idpPort),
    OIDC_ISSUER: 'http://127.0.0.1:' + idpPort, GOOGLE_CLIENT_ID: 'whispr-local', GOOGLE_CLIENT_SECRET: 'whispr-local-secret',
    WHISPR_API_ORIGIN: base, WHISPR_WEB_ORIGIN: WEB_ORIGIN, DB_POOL_MAX: '20' };
  await migrate();
  const children = [spawn(process.execPath, ['dev/mock-oidc.js'], { env, stdio: 'ignore' }),
    spawn(process.execPath, ['src/server.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] })];
  process.on('exit', () => children.forEach(c => c.kill('SIGTERM')));
  await waitFor(env.OIDC_ISSUER + '/.well-known/openid-configuration');
  await waitFor(base + '/readyz');
  return { base, children };
}

async function setupUsers(base) {
  const run = Date.now().toString(36);
  return pool(Array.from({ length: USERS }, (_, i) => i), 8, async i => {
    const api = await signIn(base, `load-${run}-${i}`);
    const me = await api.get('/v1/me');
    await api.put('/v1/me/profile', { handle: `l${run}-${i}`, displayName: 'Load ' + i });
    const device = new LoadDevice(api, me.body.account.id, 'load');
    if ((await device.register()).status !== 201) throw new Error('register failed');
    return device;
  });
}

function connect(base, device, onHint) {
  const socket = io(base, { path: '/socket.io', transports: ['websocket'], reconnection: false,
    extraHeaders: { cookie: device.api.cookie, origin: WEB_ORIGIN } });
  socket.on('mailbox', onHint);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

/** Receiver loop: on each hint, drain the mailbox, ACK, and record send→ACK latency. */
function receiver(device, sentAt, acked, errors) {
  let draining = Promise.resolve();
  return () => {
    draining = draining.then(async () => {
      const { messages } = await device.receive();
      if (!messages.length) return;
      const res = await device.ack(messages.map(m => m.messageId));
      if (res.status !== 200) errors.push('ack ' + res.status);
      for (const m of messages) if (sentAt.has(m.messageId)) acked.set(m.messageId, performance.now() - sentAt.get(m.messageId));
    }).catch(error => errors.push(String(error.message)));
    return draining;
  };
}

async function main() {
  const { base, children } = await start();
  const admin = new pg.Client(databaseConfig(process.env, 'migration'));
  await admin.connect();
  const devices = await setupUsers(base);
  const sentAt = new Map();
  const acked = new Map();
  const errors = [];
  const drains = devices.map(d => receiver(d, sentAt, acked, errors));
  const sockets = await Promise.all(devices.map((d, i) => connect(base, d, drains[i])));

  const dbBefore = (await admin.query(`SELECT xact_commit FROM pg_stat_database WHERE datname = current_database()`)).rows[0];
  const sends = devices.flatMap((d, i) => Array.from({ length: MESSAGES }, (_, k) => [d, devices[(i + 1 + k) % USERS]]));
  const enqueue = [];
  const burstStart = performance.now();
  let peakAge = 0;
  const sampler = setInterval(async () => {
    const { rows: [row] } = await admin.query(`SELECT COALESCE(EXTRACT(EPOCH FROM now() - min(created_at)) * 1000, 0) AS age
      FROM whispr_app.deliveries WHERE state = 'pending'`);
    peakAge = Math.max(peakAge, Number(row.age));
  }, 200);
  await pool(sends, CONCURRENCY, async ([from, to]) => {
    const t0 = performance.now();
    const res = await from.send(to.accountId, 'load ' + t0);
    enqueue.push(performance.now() - t0);
    if (res.status === 202) sentAt.set(res.messageId, t0); else errors.push('send ' + res.status + ' ' + res.body?.error);
  });
  const burstMs = performance.now() - burstStart;
  for (let i = 0; i < 100 && acked.size < sentAt.size; i += 1) await new Promise(r => setTimeout(r, 100));
  await Promise.all(drains.map(drain => drain()));
  clearInterval(sampler);
  await new Promise(r => setTimeout(r, 1500)); // pg_stat_database is flushed about once per second.
  const dbAfter = (await admin.query(`SELECT xact_commit, numbackends FROM pg_stat_database WHERE datname = current_database()`)).rows[0];

  // Missed-notification drill: everyone offline, mail arrives, then a simultaneous reconnect storm.
  sockets.forEach(s => s.close());
  const offline = devices.flatMap((d, i) => Array.from({ length: OFFLINE }, () => [d, devices[(i + 7) % USERS]]));
  const offlineIds = new Set();
  await pool(offline, CONCURRENCY, async ([from, to]) => {
    const res = await from.send(to.accountId, 'offline');
    if (res.status === 202) offlineIds.add(res.messageId); else errors.push('offline send ' + res.status);
  });
  const stormStart = performance.now();
  const received = new Set();
  await Promise.all(devices.map(async d => {
    const socket = await connect(base, d, () => {});
    let page;
    do {
      page = await d.receive();
      if (page.messages.length) await d.ack(page.messages.map(m => m.messageId));
      page.messages.forEach(m => received.add(m.messageId));
    } while (page.messages.length);
    socket.close();
  }));
  const stormMs = performance.now() - stormStart;
  const lost = [...offlineIds].filter(id => !received.has(id)).length;

  const report = {
    setup: { users: USERS, messagesPerUser: MESSAGES, offlinePerUser: OFFLINE, concurrency: CONCURRENCY },
    burst: { messages: sends.length, durationMs: Math.round(burstMs),
      throughputPerSecond: Math.round(sends.length / (burstMs / 1000)) },
    sendToEnqueueMs: stats(enqueue),
    sendToAckMs: stats([...acked.values()]),
    unacknowledged: sentAt.size - acked.size,
    oldestPendingPeakMs: Math.round(peakAge),
    reconnectStorm: { sockets: USERS, queued: offlineIds.size, drainMs: Math.round(stormMs), lost },
    db: { commitsDuringBurst: Number(dbAfter.xact_commit) - Number(dbBefore.xact_commit), backends: dbAfter.numbackends },
    errors: { count: errors.length, sample: [...new Set(errors)].slice(0, 5) },
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  await admin.end();
  children.forEach(c => c.kill('SIGTERM'));
  process.exitCode = lost || report.unacknowledged || errors.length ? 1 : 0;
}

main().catch(error => {
  process.stderr.write('load test failed: ' + error.message + '\n');
  process.exit(1);
});
