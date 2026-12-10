/**
 * Call signalling (Docs/SYSTEM_DESIGN.md §8.4). WebRTC offers and answers carry the DTLS fingerprints that
 * key the media encryption, so each signal is sealed to one device and signed by the sender's device key,
 * exactly like a message: the server relays them but cannot read or swap them.
 */
import { apiRequest } from "./api.js";
import { openSignal, sealSignal } from "./envelope.js";
import { deviceCertStatement, verifyStatement } from "./keys.js";
import { loadContact, UUID, verifiedDevices } from "./messenger.js";

const MAX_SDP_CHARS = 15000;
const KINDS = new Set(["offer", "answer", "decline", "busy", "cancel", "hangup", "handled"]);

export const iceServers = () => apiRequest("/v1/calls/ice");

/** Rebuilds a signal payload from known fields, or returns null. */
export function cleanSignal(payload) {
  if (!payload || typeof payload !== "object" || !KINDS.has(payload.kind)) return null;
  if (payload.kind === "offer" || payload.kind === "answer") {
    if (typeof payload.sdp !== "string" || !payload.sdp.startsWith("v=0") || payload.sdp.length > MAX_SDP_CHARS) return null;
    if (payload.kind === "answer") return { kind: "answer", sdp: payload.sdp };
    return { kind: "offer", sdp: payload.sdp, video: payload.video === true };
  }
  return { kind: payload.kind };
}

/**
 * Verified devices to signal: the peer's (`to: "peer"`) or this account's other devices (`to: "own"`),
 * optionally narrowed to `only` (device IDs). The peer must still match the pinned identity.
 */
async function targets(vault, account, local, peer, to, only) {
  let devices;
  if (to === "own") {
    const self = await apiRequest(`/v1/accounts/${account}/keys`);
    if (self.accountId !== account || self.identityKey !== local.identityKey) throw new Error("identity_mismatch");
    devices = await verifiedDevices(vault, self, local.identityKey, local.id);
  } else {
    const { directory, pin, changed } = await loadContact(vault, peer);
    if (changed || directory.identityKey !== pin.identityKey) throw new Error("identity_changed");
    devices = await verifiedDevices(vault, directory, pin.identityKey);
  }
  return only ? devices.filter(device => only.includes(device.device)) : devices;
}

/**
 * Seals `payload` for each target device and relays it. Returns the device IDs reached.
 * `to`: "peer" or "own"; `only`: optional device IDs; `onTargets(ids)` learns the devices before the
 * request is sent (a reply can arrive before it returns). A stale device list is refreshed once.
 */
export async function sendSignal({ vault, account, local, keys, peer, call, payload, to = "peer", only, onTargets }) {
  if (!cleanSignal(payload)) throw new Error("invalid_signal");
  const sender = { account, device: local.id, signingPrivateKey: keys.signing.privateKey };
  for (let attempt = 0; ; attempt += 1) {
    const devices = await targets(vault, account, local, peer, to, only);
    if (!devices.length) return [];
    onTargets?.(devices.map(device => device.device));
    const sentAt = Date.now();
    const signals = await Promise.all(devices.map(async recipient => ({
      recipientDeviceId: recipient.device,
      envelope: await sealSignal({ sender, recipient, call, sentAt, payload }),
    })));
    try {
      await apiRequest("/v1/calls/signals", { method: "POST", body: { recipientAccountId: peer, signals } });
      return devices.map(device => device.device);
    } catch (error) {
      if (error.code !== "device_list_stale" || attempt > 0) throw error;
    }
  }
}

/** The signing key of a sender device, verified under the pinned identity (this account's, or the contact's). */
function senderKey(vault, account, local, header, cache) {
  const key = header.senderAccount + ":" + header.senderDevice;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      let directory;
      let identityKey;
      if (header.senderAccount === account) {
        directory = await apiRequest(`/v1/accounts/${account}/keys`);
        identityKey = local.identityKey;
      } else {
        const contact = await loadContact(vault, header.senderAccount);
        if (contact.changed) return null;
        directory = contact.directory;
        identityKey = contact.pin.identityKey;
      }
      if (directory.identityKey !== identityKey) return null;
      const entry = directory.devices.find(device => device.id === header.senderDevice);
      const certified = entry && await verifyStatement(identityKey, deviceCertStatement({
        account: header.senderAccount, device: entry.id, signingKey: entry.signingKey, issuedAt: entry.certifiedAt,
      }), entry.certificate);
      return certified ? entry.signingKey : null;
    })());
  }
  return cache.get(key);
}

const isTransient = error => error instanceof TypeError || error?.status === 429 || error?.status >= 500;

/** Verifies and opens one fetched signal; null when it must be dropped. Transient failures throw. */
async function openOne(vault, account, local, envelope, prekeys, cache) {
  const header = envelope?.header;
  if (!UUID.test(header?.senderAccount ?? "") || !UUID.test(header.senderDevice ?? "") || !UUID.test(header.call ?? "")) return null;
  try {
    const signingKey = await senderKey(vault, account, local, header, cache);
    if (!signingKey) return null;
    const opened = await openSignal({ envelope, self: { account, device: local.id }, senderSigningKey: signingKey, prekeys });
    const payload = cleanSignal(opened.payload);
    return payload && { call: header.call, sentAt: header.sentAt, own: header.senderAccount === account,
      from: { account: header.senderAccount, device: header.senderDevice }, payload };
  } catch (error) {
    if (isTransient(error)) throw error;
    return null;
  }
}

/**
 * Fetches, verifies and returns this device's waiting signals as
 * { call, sentAt, from: { account, device }, own, payload }, and acknowledges what it processed.
 * Anything that fails verification is dropped; a network or server error stops here and leaves the rest
 * on the server for the next poll.
 */
export async function fetchSignals(vault, account, local, keys) {
  const prekeys = new Map(keys.prekeys.map(key => [key.prekeyId, key.keyPair]));
  const cache = new Map();
  const accepted = [];
  for (;;) {
    const { signals, more } = await apiRequest("/v1/calls/signals/fetch", { method: "POST", body: {} });
    let processed = null;
    let interrupted = false;
    for (const { seq, envelope } of signals) {
      try {
        const signal = await openOne(vault, account, local, envelope, prekeys, cache);
        if (signal) accepted.push(signal);
        processed = seq;
      } catch {
        interrupted = true;
        break;
      }
    }
    if (processed) await apiRequest("/v1/calls/signals/ack", { method: "POST", body: { upTo: processed } });
    if (interrupted || !more) return accepted;
  }
}
