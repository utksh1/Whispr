import { readFileSync } from 'node:fs';
import { checkServerIdentity } from 'node:tls';
import { isIP } from 'node:net';

function required(env, key) {
  if (!env[key]?.trim()) throw new Error(key + ' must be set');
  return env[key];
}

function port(value, name, fallback) {
  const raw = value ?? String(fallback);
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw new Error(name + ' must be a TCP port');
  }
  return Number(raw);
}

function connectTimeout(value) {
  if (value === undefined || value === '') return 2500;
  if (!/^\d+$/.test(value) || Number(value) < 500 || Number(value) > 30000) throw new Error('DB_CONNECT_TIMEOUT_MS must be 500-30000');
  return Number(value);
}

export function databaseConfig(env, role) {
  const host = required(env, 'DB_HOST');
  if (!isIP(host) && !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)) {
    throw new Error('DB_HOST must be a TCP hostname or address');
  }
  const mode = env.DB_TLS_MODE ?? 'verify-full';
  if (!['verify-full', 'disable'].includes(mode)) throw new Error('Invalid DB_TLS_MODE');
  if (env.DB_CA_FILE && env.DB_CA_PEM) throw new Error('Set DB_CA_FILE or DB_CA_PEM, not both');
  // DB_CA_PEM carries the certificate itself, for hosts without a file system for secrets (serverless).
  const ca = env.DB_CA_PEM?.includes('BEGIN CERTIFICATE') ? env.DB_CA_PEM.replace(/\\n/g, '\n')
    : env.DB_CA_FILE ? readFileSync(env.DB_CA_FILE, 'utf8') : undefined;
  if (env.DB_CA_PEM && !ca) throw new Error('DB_CA_PEM must be a PEM certificate');
  if (mode === 'disable' && (env.NODE_ENV === 'production' || ca)) {
    throw new Error('Production and custom CA connections require verified TLS');
  }
  const prefix = role === 'migration' ? 'DB_MIGRATOR' : 'DB_RUNTIME';
  const ssl = mode === 'disable' ? false : {
    rejectUnauthorized: true,
    checkServerIdentity: (_name, cert) => checkServerIdentity(host, cert),
    ...(ca ? { ca } : {}),
  };
  return {
    host, port: port(env.DB_PORT, 'DB_PORT', 5432), ssl,
    database: required(env, 'DB_NAME'),
    user: required(env, prefix + '_USER'),
    password: required(env, prefix + '_PASSWORD'),
    application_name: role === 'migration' ? 'whispr-migrate' : 'whispr-portable-api',
    // Raise DB_CONNECT_TIMEOUT_MS for a distant or tunnelled database (TLS setup costs several round trips).
    connectionTimeoutMillis: connectTimeout(env.DB_CONNECT_TIMEOUT_MS),
  };
}

export function poolSize(env) {
  const raw = env.DB_POOL_MAX ?? '10';
  if (!/^\d+$/.test(raw) || Number(raw) < 2 || Number(raw) > 100) throw new Error('DB_POOL_MAX must be 2-100');
  return Number(raw);
}

export function serverConfig(env) {
  return { port: port(env.PORT, 'PORT', 8080), host: env.HOST ?? '0.0.0.0' };
}
