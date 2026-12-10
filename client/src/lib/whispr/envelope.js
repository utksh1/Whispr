import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";
import { canonical, canonicalBytes, fromB64u, pad, ProtocolError, toB64u, unpad, utf8 } from "./encoding.js";
import {
  deviceCertStatement, nowSeconds, prekeyStatement, signStatement, verifyStatement,
} from "./keys.js";
import { cleanAttachment } from "./media.js";

// HPKE RFC 9180 base mode: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM.
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const MAX_BODY_CHARS = 8192;
const MAX_PADDED_BYTES = 16384;

const hpkeInfo = (recipientDevice, prekeyId) =>
  canonicalBytes({ t: "whispr.hpke-info.v1", recipientDevice, prekeyId });

async function seal(prekeyB64u, info, aad, plaintext) {
  const recipientPublicKey = await suite.kem.importKey("raw", fromB64u(prekeyB64u).buffer, true);
  const { enc, ct } = await suite.seal({ recipientPublicKey, info }, plaintext, aad);
  return { enc: toB64u(enc), ct: toB64u(ct) };
}

async function open(keyPair, info, aad, { enc, ct }) {
  try {
    return new Uint8Array(await suite.open({ recipientKey: keyPair, enc: fromB64u(enc).buffer, info },
      fromB64u(ct).buffer, aad));
  } catch {
    throw new ProtocolError("decrypt_failed");
  }
}

/**
 * Verifies one directory device entry against the account identity key the caller trusts (pinned).
 * Returns null for any device that must not receive mail.
 */
export async function verifyDirectoryDevice(identityKey, accountId, device, minRevision = 0) {
  const certOk = await verifyStatement(identityKey, deviceCertStatement({ account: accountId, device: device.id,
    signingKey: device.signingKey, issuedAt: device.certifiedAt }), device.certificate);
  if (!certOk) return null;
  const bundle = { account: accountId, device: device.id, prekeyId: device.prekeyId, prekey: device.prekey,
    revision: device.revision, expiresAt: device.expiresAt };
  const prekeyOk = await verifyStatement(device.signingKey, prekeyStatement(bundle), device.prekeySignature);
  if (!prekeyOk || device.expiresAt <= nowSeconds() || device.revision < minRevision) return null;
  return { id: device.id, signingKey: device.signingKey, prekeyId: device.prekeyId, prekey: device.prekey,
    revision: device.revision };
}

/** Seals `payload` for one recipient device and signs it with the sender's device signing key. */
export async function sealEnvelope({ sender, recipient, peerAccount, messageId, sentAt, payload }) {
  if (typeof payload.body !== "string" || payload.body.length > MAX_BODY_CHARS) throw new ProtocolError("body_too_long");
  const header = {
    t: "whispr.envelope.v1", v: 1, message: messageId, sentAt,
    senderAccount: sender.account, senderDevice: sender.device,
    recipientAccount: recipient.account, recipientDevice: recipient.device,
    peerAccount, prekeyId: recipient.prekeyId,
  };
  const plaintext = pad(canonicalBytes(payload));
  if (plaintext.length > MAX_PADDED_BYTES) throw new ProtocolError("payload_too_large");
  const { enc, ct } = await seal(recipient.prekey, hpkeInfo(recipient.device, recipient.prekeyId),
    canonicalBytes(header), plaintext);
  const sig = await signStatement(sender.signingPrivateKey, { t: "whispr.envelope.v1", header, enc, ct });
  return { header, enc, ct, sig };
}

/**
 * Opens an envelope addressed to this device. `senderSigningKey` must come from a device certificate
 * already verified against the sender's pinned identity key. `prekeys` maps prekeyId to key pairs.
 */
export async function openEnvelope({ envelope, self, senderSigningKey, prekeys }) {
  const { header, enc, ct, sig } = envelope ?? {};
  if (header?.t !== "whispr.envelope.v1" || header.v !== 1 || header.recipientDevice !== self.device ||
      header.recipientAccount !== self.account) {
    throw new ProtocolError("not_for_this_device");
  }
  if (!(await verifyStatement(senderSigningKey, { t: "whispr.envelope.v1", header, enc, ct }, sig))) {
    throw new ProtocolError("bad_envelope_signature");
  }
  const keyPair = prekeys.get(header.prekeyId);
  if (!keyPair) throw new ProtocolError("unknown_prekey");
  const plaintext = await open(keyPair, hpkeInfo(header.recipientDevice, header.prekeyId),
    canonicalBytes(header), { enc, ct });
  const payload = JSON.parse(new TextDecoder().decode(unpad(plaintext)));
  if (payload?.v !== 1 || typeof payload.body !== "string" || !["text", "media"].includes(payload.kind) ||
      (payload.kind === "text") !== (payload.attachment === undefined)) {
    throw new ProtocolError("bad_payload");
  }
  if (payload.kind === "text") return { header, payload };
  const attachment = cleanAttachment(payload.attachment);
  if (!attachment) throw new ProtocolError("bad_attachment");
  return { header, payload: { ...payload, attachment } };
}

const historyInfo = (device, prekeyId) => canonicalBytes({ t: "whispr.history-info.v1", device, prekeyId });

/**
 * Seals one part of a history transfer (raw bytes) to another device of the same account, signed by
 * the sending device. The header is authenticated as AEAD data and covered by the signature.
 */
export async function sealHistoryPart({ account, sender, signingPrivateKey, target, transfer, index, count, bytes }) {
  const header = { t: "whispr.history.v1", v: 1, account, device: target.id, sender, transfer, index, count,
    prekeyId: target.prekeyId };
  const { enc, ct } = await seal(target.prekey, historyInfo(target.id, target.prekeyId), canonicalBytes(header), bytes);
  const sig = await signStatement(signingPrivateKey, { t: "whispr.history.v1", header, enc, ct });
  return { header, enc, ct, sig };
}

/** Opens a history part addressed to this device. `senderSigningKey` must come from a verified own-device certificate. */
export async function openHistoryPart({ part, self, senderSigningKey, prekeys }) {
  const { header, enc, ct, sig } = part ?? {};
  if (header?.t !== "whispr.history.v1" || header.v !== 1 || header.device !== self.device ||
      header.account !== self.account) {
    throw new ProtocolError("not_for_this_device");
  }
  if (!(await verifyStatement(senderSigningKey, { t: "whispr.history.v1", header, enc, ct }, sig))) {
    throw new ProtocolError("bad_history_signature");
  }
  const keyPair = prekeys.get(header.prekeyId);
  if (!keyPair) throw new ProtocolError("unknown_prekey");
  return { header, bytes: await open(keyPair, historyInfo(header.device, header.prekeyId), canonicalBytes(header), { enc, ct }) };
}

const pairingStatement = ({ account, device, approver, enc, ct }) =>
  ({ t: "whispr.pairing.v1", account, device, approver, enc, ct });

/** Approver side: seal the account identity private key (JWK) to the new device's prekey. */
export async function sealPairing({ account, device, approver, approverSigningKey, prekeyId, prekey, identityJwk }) {
  const info = canonicalBytes({ t: "whispr.pairing-info.v1", account, device, prekeyId });
  const { enc, ct } = await seal(prekey, info, utf8(canonical({ account, device, approver })),
    utf8(JSON.stringify(identityJwk)));
  const sig = await signStatement(approverSigningKey, pairingStatement({ account, device, approver, enc, ct }));
  return { enc, ct, sig };
}

/** New-device side: verify the approver's signature, then recover the identity JWK. */
export async function openPairing({ account, device, approver, approverSigningKey, prekeyId, keyPair, transfer }) {
  const { enc, ct, sig } = transfer;
  if (!(await verifyStatement(approverSigningKey, pairingStatement({ account, device, approver, enc, ct }), sig))) {
    throw new ProtocolError("bad_pairing_signature");
  }
  const info = canonicalBytes({ t: "whispr.pairing-info.v1", account, device, prekeyId });
  const bytes = await open(keyPair, info, utf8(canonical({ account, device, approver })), { enc, ct });
  return JSON.parse(new TextDecoder().decode(bytes));
}

const signalInfo = (device, prekeyId) => canonicalBytes({ t: "whispr.signal-info.v1", device, prekeyId });
/** Call signals older (or newer) than this are refused, so a recorded offer cannot be replayed to ring later. */
export const SIGNAL_MAX_AGE_MS = 90_000;
const MAX_SIGNAL_BYTES = 16384;

/**
 * Seals one call signal (an object, e.g. a WebRTC offer) for one device and signs it. The header is a
 * different type from message envelopes, so a signal can never be accepted as a message or vice versa.
 */
export async function sealSignal({ sender, recipient, call, sentAt, payload }) {
  const header = { t: "whispr.signal.v1", v: 1, call, sentAt, senderAccount: sender.account, senderDevice: sender.device,
    recipientAccount: recipient.account, recipientDevice: recipient.device, prekeyId: recipient.prekeyId };
  const plaintext = utf8(JSON.stringify(payload));
  if (plaintext.length > MAX_SIGNAL_BYTES) throw new ProtocolError("signal_too_large");
  const { enc, ct } = await seal(recipient.prekey, signalInfo(recipient.device, recipient.prekeyId), canonicalBytes(header),
    plaintext);
  const sig = await signStatement(sender.signingPrivateKey, { t: "whispr.signal.v1", header, enc, ct });
  return { header, enc, ct, sig };
}

/** Opens a call signal addressed to this device; `senderSigningKey` must come from a verified device certificate. */
export async function openSignal({ envelope, self, senderSigningKey, prekeys, now = Date.now() }) {
  const { header, enc, ct, sig } = envelope ?? {};
  if (header?.t !== "whispr.signal.v1" || header.v !== 1 || header.recipientDevice !== self.device ||
      header.recipientAccount !== self.account) {
    throw new ProtocolError("not_for_this_device");
  }
  if (!Number.isSafeInteger(header.sentAt) || Math.abs(now - header.sentAt) > SIGNAL_MAX_AGE_MS) {
    throw new ProtocolError("stale_signal");
  }
  if (!(await verifyStatement(senderSigningKey, { t: "whispr.signal.v1", header, enc, ct }, sig))) {
    throw new ProtocolError("bad_signal_signature");
  }
  const keyPair = prekeys.get(header.prekeyId);
  if (!keyPair) throw new ProtocolError("unknown_prekey");
  const bytes = await open(keyPair, signalInfo(header.recipientDevice, header.prekeyId), canonicalBytes(header), { enc, ct });
  try {
    return { header, payload: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    throw new ProtocolError("bad_signal");
  }
}
