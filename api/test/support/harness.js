// In-process Whispr API on a disposable database (see scripts/with-test-db.sh).
// The identity provider is stubbed: the authorization "code" is the subject to sign in as.
import { execFile as execFileCb } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import { databaseConfig } from '../../src/config.js';
import { authConfig } from '../../src/google-oidc.js';
import { logger } from '../../src/log.js';
import { migrations } from '../../src/schema.js';
import { objectStorage, storageConfig } from '../../src/storage.js';

const execFile = promisify(execFileCb);
export const WEB_ORIGIN = 'http://localhost:3000';
const API_DIR = new URL('../../', import.meta.url);

export const stubProvider = {
  async authorize() {
    const state = randomBytes(16).toString('base64url');
    return { url: 'https://idp.test/authorize?state=' + state, state, nonce: 'n', verifier: 'v' };
  },
  async redeem(search) {
    return { issuer: 'https://idp.test', subject: new URLSearchParams(search).get('code') };
  },
};

export async function migrate() {
  await execFile(process.execPath, ['src/migrate.js'], { cwd: API_DIR, env: process.env });
}

/** The S3 store scripts/with-test-db.sh started, with its bucket ready for WEB_ORIGIN. */
export async function testMedia() {
  const config = storageConfig(process.env);
  if (!config) throw new Error('MEDIA_S3_* missing: run through scripts/with-test-db.sh');
  await objectStorage(config).setup(WEB_ORIGIN);
  return config;
}

export async function startHarness(t, { sweep = false, push = null, media = null, ice = null } = {}) {
  await migrate();
  const runtime = databaseConfig(process.env, 'runtime');
  const pool = new pg.Pool({ ...runtime, max: 20 });
  const admin = new pg.Client(databaseConfig(process.env, 'migration'));
  await admin.connect();
  const settings = authConfig({ GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test',
    WHISPR_API_ORIGIN: 'http://localhost:8080', WHISPR_WEB_ORIGIN: WEB_ORIGIN });
  const app = createApp({ pool, settings, provider: stubProvider, expectedMigrations: await migrations(),
    listenConfig: runtime, log: logger({ write: () => {} }), sweep, push, media, ice });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    await app.close();
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    await pool.end();
    await admin.end();
  });
  return { base, pool, admin, signIn: subject => signIn(base, subject) };
}

const cookieOf = response => response.headers.getSetCookie().at(-1).split(';', 1)[0];

async function signIn(base, subject) {
  const start = await fetch(base + '/auth/google', { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const done = await fetch(base + '/auth/google/callback?code=' + encodeURIComponent(subject) + '&state=' + state,
    { redirect: 'manual', headers: { cookie: cookieOf(start) } });
  if (done.status !== 303) throw new Error('sign-in failed: ' + done.status);
  return client(base, cookieOf(done));
}

/** A browser-like JSON client: session cookie, exact Origin and the CSRF header on writes. */
export function client(base, cookie) {
  async function call(method, path, body, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { cookie, Origin: WEB_ORIGIN, ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(method === 'GET' ? {} : { 'X-Whispr-CSRF': '1' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }
  return {
    cookie, base,
    get: path => call('GET', path),
    post: (path, body = {}, headers) => call('POST', path, body, headers),
    put: (path, body) => call('PUT', path, body),
    del: path => call('DELETE', path),
    raw: call,
  };
}
