import { apiRequest } from "./api";
import { fromB64u, utf8 } from "./encoding";
import { openEnvelope, sealEnvelope, verifyDirectoryDevice } from "./envelope";
import { deviceCertStatement, importVerifyKey, nowSeconds, verifyStatement } from "./keys";
import { forgetMedia, uploadAttachment } from "./media";

export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const MAX_TEXT_BYTES = 8192;
/** Copied outgoing messages the sending device had not sent yet; its own self-sync envelope later confirms them. */
export const UNCONFIRMED_STATUSES = new Set(["elsewhere_queued", "elsewhere_failed"]);
/** Mailbox TTL (14 days) plus slack, matching prekey retention. */
const TOMBSTONE_RETAIN_SECONDS = 21 * 86400;
const post = (path, body) => apiRequest(path, { method: "POST", body });

export async function loadContact(vault, accountId) {
  if (!UUID.test(accountId)) throw new Error("invalid_contact");
  const directory = await apiRequest("/v1/accounts/" + accountId + "/keys");
  if (directory.accountId !== accountId || !Number.isInteger(directory.identityVersion)) throw new Error("invalid_contact");
  await importVerifyKey(directory.identityKey);
  const pin = await vault.get("contact", accountId);
  const changed = !!pin && (pin.identityKey !== directory.identityKey || pin.identityVersion !== directory.identityVersion);
  if (changed) return { directory, pin, changed };
  const current = { ...pin, accountId, displayName: directory.displayName, handle: directory.handle,
    identityKey: directory.identityKey, identityVersion: directory.identityVersion, verified: pin?.verified ?? false };
  await vault.put("contact", accountId, current);
  return { directory, pin: current, changed };
}

export async function updateTrust(vault, accountId, expected, action) {
  const { directory, pin, changed } = await loadContact(vault, accountId);
  if (directory.identityKey !== expected.identityKey || directory.identityVersion !== expected.identityVersion) {
    throw new Error("identity_changed");
  }
  if (action === "accept" && changed && directory.identityVersion > pin.identityVersion) {
    await vault.put("contact", accountId, { accountId, displayName: directory.displayName, handle: directory.handle,
      identityKey: directory.identityKey, identityVersion: directory.identityVersion, verified: false });
  } else if (action === "verify" && !changed) {
    await vault.put("contact", accountId, { ...pin, verified: true });
  } else {
    throw new Error("identity_changed");
  }
}

export async function verifiedDevices(vault, directory, identityKey, omit) {
  const devices = [];
  for (const entry of directory.devices) {
    if (entry.id === omit) continue;
    const key = directory.accountId + ":" + entry.id;
    const previous = await vault.get("revision", key);
    const verified = await verifyDirectoryDevice(identityKey, directory.accountId, entry, previous?.revision ?? 0);
    if (!verified || (previous?.revision === entry.revision && previous.prekey !== entry.prekey)) {
      throw new Error("invalid_recipient_device");
    }
    await vault.put("revision", key, { revision: verified.revision, prekey: verified.prekey });
    devices.push({ ...verified, device: verified.id, account: directory.accountId });
  }
  return devices;
}

/** Queues a message; `attachment` is an uploaded media descriptor (media.js), and then the text may be empty. */
export async function queueMessage(vault, local, peer, body, expected, attachment, options = {}) {
  if ((!body.trim() && !attachment && !options.pendingMedia) || utf8(body).length > MAX_TEXT_BYTES) throw new Error("body_too_long");
  if (options.pendingMedia && !(options.bytes instanceof Uint8Array)) throw new Error("media_local_missing");
  const pin = await vault.get("contact", peer);
  if (!pin || pin.identityKey !== expected.identityKey || pin.identityVersion !== expected.identityVersion) throw new Error("identity_changed");
  const message = { id: options.id ?? crypto.randomUUID(), device: local.id, peer, direction: "out", body,
    sentAt: nowSeconds(), status: "queued", identityKey: pin.identityKey, identityVersion: pin.identityVersion,
    ...(attachment ? { attachment } : {}), ...(options.pendingMedia ? { pendingMedia: options.pendingMedia } : {}) };
  if (options.pendingMedia) await vault.putOutboxMessage(message, options.bytes);
  else await vault.put("message", message.id, message);
  return message;
}

async function sendQueued(vault, account, local, keys, message) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { directory, pin, changed } = await loadContact(vault, message.peer);
    if (changed || pin.identityKey !== message.identityKey || pin.identityVersion !== message.identityVersion) {
      throw new Error("identity_changed");
    }
    const self = await apiRequest("/v1/accounts/" + account + "/keys");
    if (self.accountId !== account || self.identityKey !== local.identityKey) throw new Error("identity_mismatch");
    const peerDevices = await verifiedDevices(vault, directory, pin.identityKey);
    if (!peerDevices.length) throw new Error("no_recipient_device");
    const recipients = [...peerDevices, ...await verifiedDevices(vault, self, local.identityKey, local.id)];
    const sender = { account, device: local.id, signingPrivateKey: keys.signing.privateKey };
    const envelopes = await Promise.all(recipients.map(async recipient => ({
      recipientDeviceId: recipient.device,
      envelope: await sealEnvelope({ sender, recipient, peerAccount: message.peer, messageId: message.id,
        sentAt: message.sentAt, payload: message.attachment
          ? { v: 1, kind: "media", body: message.body, sentAt: message.sentAt, attachment: message.attachment }
          : { v: 1, kind: "text", body: message.body, sentAt: message.sentAt } }),
    })));
    try {
      const body = { messageId: message.id, recipientAccountId: message.peer, envelopes };
      if (utf8(JSON.stringify(body)).length > 256 * 1024) throw new Error("fanout_too_large");
      await post("/v1/messages", body);
      await vault.put("message", message.id, { ...message, status: "accepted" });
      return;
    } catch (error) {
      if (error.code !== "device_list_stale" || attempt > 0) throw error;
    }
  }
}

async function acceptEnvelope(vault, account, local, keys, row, senders) {
  const { envelope, messageId } = row;
  const header = envelope?.header;
  if (!UUID.test(messageId) || header?.message !== messageId || !UUID.test(header.senderAccount) ||
      !UUID.test(header.senderDevice) || !UUID.test(header.peerAccount) ||
      !Number.isSafeInteger(header.sentAt) || header.sentAt < 0 || header.sentAt > 8640000000000) return false;
  const own = header.senderAccount === account;
  if (own ? header.peerAccount === account : header.peerAccount !== account) return false;
  const existing = await vault.get("message", messageId);
  if (existing) {
    const matches = existing.sender === header.senderAccount && existing.sourceDevice === header.senderDevice;
    // A copied message that was still unsent is confirmed, after full verification below, by the self-sync envelope.
    if (!matches || !own || !UNCONFIRMED_STATUSES.has(existing.status)) return matches;
  }
  // A redelivered envelope for a message the user deleted from this browser: acknowledge, do not restore.
  const tombstone = await vault.get("tombstone", messageId);
  if (tombstone) return tombstone.peer === (own ? header.peerAccount : header.senderAccount);
  if (!senders.has(header.senderAccount)) {
    const contact = own
      ? { directory: await apiRequest("/v1/accounts/" + account + "/keys"), pin: { identityKey: local.identityKey } }
      : await loadContact(vault, header.senderAccount);
    senders.set(header.senderAccount, contact);
  }
  const { directory, pin, changed } = senders.get(header.senderAccount);
  if (changed || directory.identityKey !== pin.identityKey) return false;
  const sender = directory.devices.find(entry => entry.id === header.senderDevice);
  if (!sender || !await verifyStatement(pin.identityKey, deviceCertStatement({
    account: header.senderAccount, device: sender.id, signingKey: sender.signingKey, issuedAt: sender.certifiedAt,
  }), sender.certificate)) return false;
  const prekeys = new Map(keys.prekeys.map(key => [key.prekeyId, key.keyPair]));
  let message;
  try {
    message = await openEnvelope({ envelope, self: { account, device: local.id }, senderSigningKey: sender.signingKey, prekeys });
  } catch { return false; }
  if (message.payload.sentAt !== header.sentAt) return false;
  const peer = own ? header.peerAccount : header.senderAccount;
  if (own) {
    try { await loadContact(vault, peer); } catch (error) { if (error.status !== 404) throw error; }
  }
  // This single encrypted record is both history and the dedup marker. Commit before ACK.
  // `receivedAt` is this device's clock; unread state and list order use it instead of the sender's `sentAt`.
  await vault.put("message", messageId, { id: messageId, body: message.payload.body, peer, sentAt: header.sentAt,
    receivedAt: nowSeconds(), sourceDevice: header.senderDevice, sender: header.senderAccount,
    direction: own ? "out" : "in", status: own ? "synced" : "received",
    ...(message.payload.attachment ? { attachment: message.payload.attachment } : {}) });
  return true;
}

/**
 * Fetches, verifies, stores and acknowledges everything pending for this device.
 * Returns { skipped, history }: history is true when a complete history transfer is waiting.
 */
export async function sweepMailbox(vault, account, local, keys) {
  let after = "0";
  let skipped = 0;
  let history = false;
  const senders = new Map();
  for (;;) {
    const page = await apiRequest("/v1/mailbox?limit=50&after=" + after);
    if (page.history === true) history = true;
    const messageIds = [];
    for (const row of page.envelopes) {
      try {
        if (await acceptEnvelope(vault, account, local, keys, row, senders)) messageIds.push(row.messageId);
        else skipped += 1;
      } catch (error) {
        if (error.status !== 404) throw error;
        skipped += 1;
      }
    }
    if (messageIds.length) await post("/v1/mailbox/ack", { messageIds });
    if (!page.more || page.next === after) return { skipped, history };
    after = page.next;
  }
}

export async function syncOutbox(vault, account, local, keys) {
  const messages = await vault.list("message");
  for (const message of messages) {
    if (message.device !== local.id || message.status !== "queued") continue;
    let ready = message;
    try {
      if (message.pendingMedia) {
        const { pin, changed } = await loadContact(vault, message.peer);
        if (changed || pin.identityKey !== message.identityKey || pin.identityVersion !== message.identityVersion) {
          throw new Error("identity_changed");
        }
        const bytes = await vault.getBytes("outbox-media", message.id);
        if (!bytes) throw new Error("media_local_missing");
        const attachment = await uploadAttachment(vault, { ...message.pendingMedia, bytes });
        const { pendingMedia, ...rest } = message;
        ready = { ...rest, attachment };
        await vault.putOutboxMessage(ready);
      }
      await sendQueued(vault, account, local, keys, ready);
    } catch (error) {
      if (error.status === 401 || error.status === 403 || error.status === 429 || error.status >= 500 || error instanceof TypeError ||
          (!error.code && !["identity_changed", "identity_mismatch", "invalid_recipient_device", "no_recipient_device",
            "fanout_too_large", "media_local_missing"].includes(error.message))) throw error;
      await vault.put("message", message.id, { ...ready, status: "failed", failure: error.code || error.message });
    }
  }
  const pending = (await vault.list("message")).filter(message => message.device === local.id && message.status === "accepted");
  for (let offset = 0; offset < pending.length; offset += 100) {
    const batch = pending.slice(offset, offset + 100);
    const { deliveries } = await post("/v1/deliveries/query", { messageIds: batch.map(message => message.id) });
    for (const message of batch) {
      const counts = deliveries[message.id];
      const status = counts?.delivered ? "delivered" : counts?.expired && !counts.pending ? "expired" : null;
      if (status) await vault.put("message", message.id, { ...message, status });
    }
  }
}
/** Advances the conversation's read marker; never moves it backwards. */
export async function markRead(vault, peer, at) {
  const current = await vault.get("read", peer);
  if (current && current.at >= at) return;
  await vault.put("read", peer, { peer, at });
}

/**
 * Removes a conversation's saved history from this browser only. Queued messages to the peer are
 * dropped too. Each deleted id leaves a tombstone so a redelivered, not-yet-acknowledged envelope is
 * not restored; tombstones outlive the mailbox TTL and are then pruned. Call under the account lock.
 */
export async function deleteConversation(vault, peer) {
  const now = nowSeconds();
  const messages = await vault.list("message");
  for (const message of messages) {
    if (message.peer !== peer) continue;
    await vault.put("tombstone", message.id, { id: message.id, peer, deletedAt: now });
    await vault.remove("message", message.id);
    if (message.attachment) await forgetMedia(vault, message.attachment.id);
    if (message.pendingMedia) await vault.remove("outbox-media", message.id);
  }
  await vault.remove("read", peer);
  for (const tombstone of await vault.list("tombstone")) {
    if (tombstone.deletedAt + TOMBSTONE_RETAIN_SECONDS < now) await vault.remove("tombstone", tombstone.id);
  }
}

export async function retryMessage(vault, local, id) {
  const message = await vault.get("message", id);
  if (!message || message.device !== local.id || message.status !== "failed") return;
  const { pin, changed } = await loadContact(vault, message.peer);
  if (changed || pin.identityKey !== message.identityKey || pin.identityVersion !== message.identityVersion) {
    throw new Error("identity_changed");
  }
  await vault.put("message", id, { ...message, status: "queued", failure: undefined });
}
