// Server-side half of the Whispr signed-statement protocol (Docs/SYSTEM_DESIGN.md §4.1).
// The browser implementation lives in client/src/lib/whispr/encoding.js and keys.js;
// both are checked against test/vectors/canonical.json.
import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const B64URL = /^[A-Za-z0-9_-]*$/;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };

export class ProtocolError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export const fromB64u = value => {
  if (typeof value !== 'string' || !B64URL.test(value)) throw new ProtocolError('bad_base64url');
  return new Uint8Array(Buffer.from(value, 'base64url'));
};
export const toB64u = bytes => Buffer.from(bytes).toString('base64url');

/** Canonical JSON: sorted keys, no whitespace; only strings, safe integers, booleans and plain objects. */
export function canonical(value) {
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new ProtocolError('non_integer_number');
    return String(value);
  }
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype) {
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  throw new ProtocolError('unsupported_canonical_value');
}

export const canonicalBytes = value => new TextEncoder().encode(canonical(value));

export async function importSigningKey(spkiB64u) {
  const bytes = fromB64u(spkiB64u);
  if (bytes.length !== 91) throw new ProtocolError('bad_signing_key');
  try {
    return await subtle.importKey('spki', bytes, ECDSA, false, ['verify']);
  } catch {
    throw new ProtocolError('bad_signing_key');
  }
}

/** True only for a valid P1363 ECDSA-P256/SHA-256 signature over canonical(statement). */
export async function verifyStatement(spkiB64u, statement, signatureB64u) {
  const key = await importSigningKey(spkiB64u);
  const signature = fromB64u(signatureB64u);
  if (signature.length !== 64) return false;
  return subtle.verify(SIGN, key, signature, canonicalBytes(statement));
}

/** Validates an uncompressed P-256 public point (the HPKE prekey). */
export async function assertPrekey(rawB64u) {
  const bytes = fromB64u(rawB64u);
  if (bytes.length !== 65 || bytes[0] !== 4) throw new ProtocolError('bad_prekey');
  try {
    await subtle.importKey('raw', bytes, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    throw new ProtocolError('bad_prekey');
  }
}

export const deviceCertStatement = ({ account, device, signingKey, issuedAt }) =>
  ({ t: 'whispr.device-cert.v1', account, device, signingKey, issuedAt });

export const prekeyStatement = ({ account, device, prekeyId, prekey, revision, expiresAt }) =>
  ({ t: 'whispr.prekey.v1', account, device, prekeyId, prekey, revision, expiresAt });

export const deviceProofStatement = ({ account, device, challenge }) =>
  ({ t: 'whispr.device-proof.v1', account, device, challenge });
