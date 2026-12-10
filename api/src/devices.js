import { randomBytes } from 'node:crypto';
import { NOTIFY_DEVICE, notifyDevices, transaction } from './db.js';
import { HttpError } from './http-kit.js';
import {
  assertPrekey, deviceCertStatement, deviceProofStatement, prekeyStatement, verifyStatement,
} from './protocol.js';
import * as v from './validate.js';

export const MAX_LIVE_DEVICES = 10;
const CHALLENGE_SECONDS = 120;
const MAX_PREKEY_LIFETIME_SECONDS = 31 * 86400;
const DEVICE_COLUMNS = `id, status, label, signing_key AS "signingKey", certificate, certified_at::float8 AS "certifiedAt",
  prekey_id AS "prekeyId", prekey, prekey_revision AS "revision", prekey_expires_at::float8 AS "expiresAt",
  prekey_signature AS "prekeySignature", created_at AS "createdAt", activated_at AS "activatedAt",
  revoked_at AS "revokedAt"`;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const deny = code => new HttpError(403, code);
const conflict = code => new HttpError(409, code);

async function requireSignature(key, statement, sig, code) {
  if (!(await verifyStatement(key, statement, sig))) throw new HttpError(400, code);
}

/** Validates a signed prekey bundle for (account, device) under the device signing key. */
export async function checkPrekey(bundle, account, device, signingKey) {
  v.object(bundle, 'prekey');
  const fields = {
    account, device,
    prekeyId: v.int(bundle.prekeyId, 'prekey_id', 1, 2 ** 31 - 1),
    prekey: v.prekeyPoint(bundle.prekey),
    revision: v.int(bundle.revision, 'prekey_revision', 1, 2 ** 31 - 1),
    expiresAt: v.int(bundle.expiresAt, 'prekey_expiry', 0, Number.MAX_SAFE_INTEGER),
  };
  const now = nowSeconds();
  if (fields.expiresAt <= now || fields.expiresAt > now + MAX_PREKEY_LIFETIME_SECONDS) {
    throw new HttpError(400, 'invalid_prekey_expiry');
  }
  await assertPrekey(fields.prekey);
  await requireSignature(signingKey, prekeyStatement(fields), v.signature(bundle.signature), 'bad_prekey_signature');
  return { ...fields, signature: bundle.signature };
}

async function consumeChallenge(db, tokenHash) {
  const { rows: [row] } = await db.query(`UPDATE whispr_app.sessions s
    SET challenge = NULL, challenge_expires_at = NULL
    FROM (SELECT challenge, challenge_expires_at FROM whispr_app.sessions WHERE token_hash = $1 FOR UPDATE) old
    WHERE s.token_hash = $1 RETURNING old.challenge, old.challenge_expires_at > now() AS fresh`, [tokenHash]);
  if (!row?.challenge || !row.fresh) throw new HttpError(400, 'challenge_expired');
  return row.challenge;
}

async function checkProof(db, session, device, signingKey, proof) {
  const challenge = await consumeChallenge(db, session.tokenHash);
  await requireSignature(signingKey, deviceProofStatement({ account: session.accountId, device, challenge }),
    v.signature(proof, 'proof'), 'bad_device_proof');
}

/** Revokes devices: ends their sessions, expires their pending mail and kicks their sockets. */
export async function revokeDevices(db, deviceIds) {
  if (!deviceIds.length) return;
  await db.query(`UPDATE whispr_app.devices SET status = 'revoked', revoked_at = now()
    WHERE id = ANY($1::uuid[]) AND status <> 'revoked'`, [deviceIds]);
  await db.query(`UPDATE whispr_app.sessions SET revoked_at = now()
    WHERE device_id = ANY($1::uuid[]) AND revoked_at IS NULL`, [deviceIds]);
  await db.query('DELETE FROM whispr_app.pending_envelopes WHERE recipient_device_id = ANY($1::uuid[])', [deviceIds]);
  await db.query(`UPDATE whispr_app.deliveries SET state = 'expired', terminal_at = now(), push_at = NULL
    WHERE recipient_device_id = ANY($1::uuid[]) AND state = 'pending'`, [deviceIds]);
  await db.query('DELETE FROM whispr_app.device_pairings WHERE device_id = ANY($1::uuid[])', [deviceIds]);
  await db.query('DELETE FROM whispr_app.push_subscriptions WHERE device_id = ANY($1::uuid[])', [deviceIds]);
  await db.query(`DELETE FROM whispr_app.history_parts
    WHERE target_device_id = ANY($1::uuid[]) OR sender_device_id = ANY($1::uuid[])`, [deviceIds]);
  await db.query(`DELETE FROM whispr_app.call_signals
    WHERE recipient_device_id = ANY($1::uuid[]) OR sender_device_id = ANY($1::uuid[])`, [deviceIds]);
  await notifyDevices(db, NOTIFY_DEVICE, deviceIds, 'revoked');
}

export function deviceService(pool) {
  return {
    async challenge(session) {
      const challenge = randomBytes(32).toString('base64url');
      await pool.query(`UPDATE whispr_app.sessions SET challenge = $2,
        challenge_expires_at = now() + ($3 * interval '1 second') WHERE token_hash = $1`,
      [session.tokenHash, challenge, CHALLENGE_SECONDS]);
      return { challenge };
    },

    register: (session, body) => transaction(pool, db => register(db, session, body)),

    bind: (session, body) => transaction(pool, async db => {
      if (session.deviceId) throw conflict('device_already_bound');
      const deviceId = v.uuid(body.deviceId, 'device_id');
      const { rows: [device] } = await db.query(`SELECT signing_key, status FROM whispr_app.devices
        WHERE id = $1 AND account_id = $2 FOR SHARE`, [deviceId, session.accountId]);
      if (!device || device.status === 'revoked') throw deny('device_unavailable');
      await checkProof(db, session, deviceId, device.signing_key, body.proof);
      await db.query('UPDATE whispr_app.sessions SET device_id = $2 WHERE token_hash = $1',
        [session.tokenHash, deviceId]);
      return { device: { id: deviceId, status: device.status } };
    }),

    async list(session) {
      const { rows } = await pool.query(`SELECT ${DEVICE_COLUMNS} FROM whispr_app.devices
        WHERE account_id = $1 ORDER BY created_at`, [session.accountId]);
      return { devices: rows.map(row => ({ ...row, current: row.id === session.deviceId })) };
    },

    approve: (session, targetId, body) => transaction(pool, db => approve(db, session, targetId, body)),

    async pairing(session) {
      const { rows: [row] } = await pool.query(`SELECT p.transfer, a.id, a.signing_key AS "signingKey",
          a.certificate, a.certified_at::float8 AS "certifiedAt"
        FROM whispr_app.device_pairings p JOIN whispr_app.devices a ON a.id = p.approver_device_id
        WHERE p.device_id = $1`, [session.deviceId]);
      if (!row) throw new HttpError(404, 'pairing_not_ready');
      const { transfer, ...approver } = row;
      return { transfer: JSON.parse(transfer), approver };
    },

    async confirmPairing(session) {
      await pool.query('DELETE FROM whispr_app.device_pairings WHERE device_id = $1', [session.deviceId]);
    },

    revoke: (session, targetId) => transaction(pool, async db => {
      const id = v.uuid(targetId, 'device_id');
      const { rowCount } = await db.query(`SELECT 1 FROM whispr_app.devices
        WHERE id = $1 AND account_id = $2 AND status <> 'revoked' FOR UPDATE`, [id, session.accountId]);
      if (!rowCount) throw new HttpError(404, 'device_not_found');
      await revokeDevices(db, [id]);
    }),

    rotatePrekey: (session, body) => transaction(pool, async db => {
      const { rows: [device] } = await db.query(`SELECT signing_key, prekey_revision FROM whispr_app.devices
        WHERE id = $1 FOR UPDATE`, [session.deviceId]);
      const bundle = await checkPrekey(body, session.accountId, session.deviceId, device.signing_key);
      if (bundle.revision <= device.prekey_revision) throw conflict('stale_prekey_revision');
      await db.query(`UPDATE whispr_app.devices SET prekey_id = $2, prekey = $3, prekey_revision = $4,
        prekey_expires_at = $5, prekey_signature = $6 WHERE id = $1`,
      [session.deviceId, bundle.prekeyId, bundle.prekey, bundle.revision, bundle.expiresAt, bundle.signature]);
      return { revision: bundle.revision };
    }),
  };
}

async function register(db, session, body) {
  if (session.deviceId) throw conflict('device_already_bound');
  const mode = body.mode;
  if (!['first', 'pair', 'reset', 'recover'].includes(mode)) throw new HttpError(400, 'invalid_mode');
  if (mode === 'reset' && body.confirm !== 'reset-identity') throw new HttpError(400, 'reset_not_confirmed');
  const device = v.object(body.device, 'device');
  const deviceId = v.uuid(device.id, 'device_id');
  const label = v.text(device.label, 'label', 1, 64);
  const signingKey = v.signingKey(device.signingKey);
  await checkProof(db, session, deviceId, signingKey, body.proof);
  const prekey = await checkPrekey(body.prekey, session.accountId, deviceId, signingKey);

  const { rows: [profile] } = await db.query(`SELECT identity_key, identity_version FROM whispr_app.profiles
    WHERE account_id = $1 FOR UPDATE`, [session.accountId]);
  if (!profile) throw conflict('profile_required');
  if (mode === 'first' && profile.identity_key) throw conflict('identity_exists');
  if (mode !== 'first' && !profile.identity_key) throw conflict('identity_missing');

  const live = await db.query(`SELECT id FROM whispr_app.devices WHERE account_id = $1 AND status <> 'revoked'`,
    [session.accountId]);
  if (mode !== 'reset' && live.rowCount >= MAX_LIVE_DEVICES) throw conflict('device_limit');

  let certificate = null;
  if (mode !== 'pair') {
    // Recovery requires possession of the existing identity key as well as the Google session.
    const identityKey = mode === 'recover' ? profile.identity_key : v.signingKey(body.identityKey, 'identity_key');
    certificate = await checkCertificate(body.certificate, identityKey, session.accountId, deviceId, signingKey);
    if (mode === 'reset') await revokeDevices(db, live.rows.map(row => row.id));
    if (mode !== 'recover') {
      await db.query(`UPDATE whispr_app.profiles SET identity_key = $2, identity_version = identity_version + 1,
        updated_at = now() WHERE account_id = $1`, [session.accountId, identityKey]);
    }
  }
  const status = mode === 'pair' ? 'pending' : 'active';
  await db.query(`INSERT INTO whispr_app.devices (id, account_id, status, label, signing_key, certificate,
      certified_at, prekey_id, prekey, prekey_revision, prekey_expires_at, prekey_signature, activated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $3 = 'active' THEN now() END)`,
  [deviceId, session.accountId, status, label, signingKey, certificate?.signature ?? null,
    certificate?.issuedAt ?? null, prekey.prekeyId, prekey.prekey, prekey.revision, prekey.expiresAt,
    prekey.signature]).catch(error => {
    if (error.code === '23505') throw conflict('device_exists');
    throw error;
  });
  await db.query('UPDATE whispr_app.sessions SET device_id = $2 WHERE token_hash = $1', [session.tokenHash, deviceId]);
  return { status: 201, body: { device: { id: deviceId, status } } };
}

async function checkCertificate(cert, identityKey, account, device, signingKey) {
  v.object(cert, 'certificate');
  const issuedAt = v.int(cert.issuedAt, 'certificate_issued_at', 0, Number.MAX_SAFE_INTEGER);
  if (Math.abs(issuedAt - nowSeconds()) > 600) throw new HttpError(400, 'invalid_certificate_issued_at');
  await requireSignature(identityKey, deviceCertStatement({ account, device, signingKey, issuedAt }),
    v.signature(cert.signature, 'certificate'), 'bad_certificate');
  return { issuedAt, signature: cert.signature };
}

async function approve(db, session, targetId, body) {
  const id = v.uuid(targetId, 'device_id');
  const { rows: [target] } = await db.query(`SELECT signing_key, status FROM whispr_app.devices
    WHERE id = $1 AND account_id = $2 FOR UPDATE`, [id, session.accountId]);
  if (!target || target.status !== 'pending') throw new HttpError(404, 'pending_device_not_found');
  const { rows: [{ identity_key: identityKey }] } = await db.query(
    'SELECT identity_key FROM whispr_app.profiles WHERE account_id = $1', [session.accountId]);
  const certificate = await checkCertificate(body.certificate, identityKey, session.accountId, id, target.signing_key);
  const raw = v.object(body.transfer, 'transfer');
  const transfer = { enc: v.b64u(raw.enc, 'transfer'), ct: v.b64u(raw.ct, 'transfer'), sig: v.signature(raw.sig, 'transfer') };
  if (transfer.enc.length + transfer.ct.length > 3500) throw new HttpError(400, 'invalid_transfer');
  const { rows: [approver] } = await db.query('SELECT signing_key FROM whispr_app.devices WHERE id = $1',
    [session.deviceId]);
  await requireSignature(approver.signing_key, { t: 'whispr.pairing.v1', account: session.accountId, device: id,
    approver: session.deviceId, enc: transfer.enc, ct: transfer.ct }, transfer.sig, 'bad_transfer_signature');
  await db.query(`UPDATE whispr_app.devices SET status = 'active', certificate = $2, certified_at = $3,
    activated_at = now() WHERE id = $1`, [id, certificate.signature, certificate.issuedAt]);
  await db.query(`INSERT INTO whispr_app.device_pairings (device_id, approver_device_id, transfer)
    VALUES ($1, $2, $3)`, [id, session.deviceId, JSON.stringify(transfer)]);
  await notifyDevices(db, NOTIFY_DEVICE, [id], 'approved');
  return { device: { id, status: 'active' } };
}
