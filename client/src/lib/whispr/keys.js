import { canonical, canonicalBytes, fromB64u, ProtocolError, toB64u, utf8 } from "./encoding.js";

const subtle = () => globalThis.crypto.subtle;
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };

export const PREKEY_ROTATE_SECONDS = 7 * 86400;
export const PREKEY_LIFETIME_SECONDS = 30 * 86400;
/** Superseded prekey private keys are kept for the 14-day mailbox TTL plus 7 days of slack. */
export const PREKEY_RETAIN_SECONDS = 21 * 86400;

export const nowSeconds = () => Math.floor(Date.now() / 1000);

/** ECDSA P-256 key pair. Only the account identity key is extractable (it moves during pairing). */
export const generateSigningKeyPair = (extractable = false) =>
  subtle().generateKey(ECDSA, extractable, ["sign", "verify"]);

export async function exportSpki(publicKey) {
  return toB64u(await subtle().exportKey("spki", publicKey));
}

export async function importVerifyKey(spkiB64u) {
  const bytes = fromB64u(spkiB64u);
  if (bytes.length !== 91) throw new ProtocolError("bad_signing_key");
  return subtle().importKey("spki", bytes, ECDSA, false, ["verify"]);
}

export async function signStatement(privateKey, statement) {
  return toB64u(await subtle().sign(SIGN, privateKey, canonicalBytes(statement)));
}

export async function verifyStatement(spkiB64u, statement, signatureB64u) {
  try {
    const signature = fromB64u(signatureB64u);
    if (signature.length !== 64) return false;
    return await subtle().verify(SIGN, await importVerifyKey(spkiB64u), signature, canonicalBytes(statement));
  } catch {
    return false;
  }
}

export const exportPrivateJwk = (privateKey) => subtle().exportKey("jwk", privateKey);
export const importSigningPrivateJwk = (jwk, extractable = false) =>
  subtle().importKey("jwk", jwk, ECDSA, extractable, ["sign"]);

/** Fresh HPKE recipient key: non-extractable private part, raw public point. */
export async function generatePrekey(prekeyId) {
  const keyPair = await subtle().generateKey(ECDH, false, ["deriveBits"]);
  const prekey = toB64u(await subtle().exportKey("raw", keyPair.publicKey));
  return { prekeyId, prekey, keyPair, createdAt: nowSeconds() };
}

export const deviceCertStatement = ({ account, device, signingKey, issuedAt }) =>
  ({ t: "whispr.device-cert.v1", account, device, signingKey, issuedAt });
export const prekeyStatement = ({ account, device, prekeyId, prekey, revision, expiresAt }) =>
  ({ t: "whispr.prekey.v1", account, device, prekeyId, prekey, revision, expiresAt });
export const deviceProofStatement = ({ account, device, challenge }) =>
  ({ t: "whispr.device-proof.v1", account, device, challenge });

export async function signPrekeyBundle(signingPrivateKey, fields) {
  return { ...fields, signature: await signStatement(signingPrivateKey, prekeyStatement(fields)) };
}

export async function certifyDevice(identityPrivateKey, { account, device, signingKey }) {
  const issuedAt = nowSeconds();
  return { issuedAt, signature: await signStatement(identityPrivateKey,
    deviceCertStatement({ account, device, signingKey, issuedAt })) };
}

async function sha256(bytes) {
  return new Uint8Array(await subtle().digest("SHA-256", bytes));
}

function digits(bytes, groups) {
  const out = [];
  for (let i = 0; i < groups; i += 1) {
    const chunk = bytes.slice(i * 5, i * 5 + 5).reduce((acc, byte) => acc * 256 + byte, 0);
    out.push(String(chunk % 100000).padStart(5, "0"));
  }
  return out;
}

/** 60-digit safety number, identical on both sides of a conversation (Docs/SYSTEM_DESIGN.md §4.3). */
export async function safetyNumber(a, b) {
  const [first, second] = [a, b].sort((x, y) => (x.accountId < y.accountId ? -1 : 1));
  const material = canonical({ t: "whispr.safety-number.v1",
    a: { account: first.accountId, key: first.identityKey },
    b: { account: second.accountId, key: second.identityKey } });
  const hash = await sha256(utf8(material));
  const extra = await sha256(hash);
  const bytes = new Uint8Array([...hash, ...extra]);
  return digits(bytes, 12).join(" ");
}

/** 16-digit code a pending device displays; the approving device must show the same code. */
export async function pairingCode(signingKeySpki) {
  const hash = await sha256(fromB64u(signingKeySpki));
  return digits(hash, 4).map((group) => group.slice(1)).join(" ");
}

export async function fingerprint(spkiB64u) {
  return toB64u(await sha256(fromB64u(spkiB64u)));
}
