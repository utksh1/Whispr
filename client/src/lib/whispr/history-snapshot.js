/**
 * What a history transfer carries between one account's own devices, and how a receiving device
 * merges it. Every record is rebuilt from whitelisted fields on both ends, and merging never
 * overwrites what the receiving device already has.
 */
import { ProtocolError } from "./encoding";
import { nowSeconds } from "./keys";
import { cleanAttachment } from "./media";
import { markRead, MAX_TEXT_BYTES, UUID } from "./messenger";

export const SNAPSHOT_FORMAT = "whispr.history-export.v1";
const MAX_RECORDS = 200_000;
const MAX_ARCHIVE_MESSAGES = 10_000;
const HANDLE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const SPKI = /^[A-Za-z0-9_-]{122}$/;
const ARCHIVE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** How an outgoing message's state reads on another device. Anything unknown is dropped to "synced". */
const OUTGOING_STATUS = {
  delivered: "delivered", expired: "expired", accepted: "synced", synced: "synced",
  queued: "elsewhere_queued", elsewhere_queued: "elsewhere_queued",
  failed: "elsewhere_failed", elsewhere_failed: "elsewhere_failed",
};
/** A snapshot older than this is refused: tombstones (21 days) still outlive anything it could revive. */
export const MAX_SNAPSHOT_AGE_SECONDS = 8 * 86400;
/** Tolerated clock difference between two of the account's devices. */
const MAX_CLOCK_SKEW_SECONDS = 600;

const isUuid = value => typeof value === "string" && UUID.test(value);
const isTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000;
const isText = (value, min, max) => typeof value === "string" && value.length >= min && value.length <= max;

function cleanMessage(message, account) {
  if (!isUuid(message?.id) || !isUuid(message.peer) || message.peer === account || !isText(message.body, 0, MAX_TEXT_BYTES) ||
      !isTime(message.sentAt) || (message.receivedAt !== undefined && !isTime(message.receivedAt))) return null;
  const attachment = message.attachment === undefined ? undefined : cleanAttachment(message.attachment);
  if (attachment === null) return null;
  const base = { id: message.id, body: message.body, peer: message.peer, sentAt: message.sentAt,
    ...(message.receivedAt === undefined ? {} : { receivedAt: message.receivedAt }), ...(attachment ? { attachment } : {}) };
  if (message.direction === "in") {
    if (message.sender !== message.peer || !isUuid(message.sourceDevice)) return null;
    return { ...base, direction: "in", sender: message.peer, sourceDevice: message.sourceDevice, status: "received" };
  }
  if (message.direction !== "out") return null;
  // Messages written on the exporting device carry `device`; ones it learned by self-sync carry `sourceDevice`.
  const sourceDevice = message.sourceDevice ?? message.device;
  if (!isUuid(sourceDevice)) return null;
  return { ...base, direction: "out", sender: account, sourceDevice, status: OUTGOING_STATUS[message.status] ?? "synced" };
}

function cleanContact(contact, account) {
  if (!isUuid(contact?.accountId) || contact.accountId === account || !isText(contact.displayName, 1, 64) ||
      !HANDLE.test(contact.handle ?? "") || !SPKI.test(contact.identityKey ?? "") ||
      !Number.isSafeInteger(contact.identityVersion) || contact.identityVersion < 0) return null;
  return { accountId: contact.accountId, displayName: contact.displayName, handle: contact.handle,
    identityKey: contact.identityKey, identityVersion: contact.identityVersion, verified: contact.verified === true };
}

const cleanRead = read => (isUuid(read?.peer) && isTime(read.at) ? { peer: read.peer, at: read.at } : null);

const cleanTombstone = tombstone => (isUuid(tombstone?.id) && isUuid(tombstone.peer) && isTime(tombstone.deletedAt)
  ? { id: tombstone.id, peer: tombstone.peer, deletedAt: tombstone.deletedAt } : null);

function cleanArchive(archive) {
  if (!ARCHIVE_ID.test(archive?.id ?? "") || !Array.isArray(archive.conversations) ||
      archive.conversations.length < 1 || archive.conversations.length > 200) return null;
  let total = 0;
  const conversations = [];
  for (const conversation of archive.conversations) {
    if (!isText(conversation?.title, 1, 160) || !Array.isArray(conversation.messages)) return null;
    total += conversation.messages.length;
    if (total > MAX_ARCHIVE_MESSAGES) return null;
    const messages = conversation.messages.map(message => (isText(message?.body, 0, 16384) &&
      ["in", "out"].includes(message.direction) && isTime(message.sentAt)
      ? { body: message.body, direction: message.direction, sentAt: message.sentAt } : null));
    if (messages.includes(null)) return null;
    conversations.push({ title: conversation.title, messages });
  }
  return { id: archive.id, conversations, importedAt: Number.isSafeInteger(archive.importedAt) ? archive.importedAt : Date.now() };
}

/**
 * Validates a snapshot for `account` and rebuilds every record from known fields. Records that fail
 * validation are dropped (and counted); a snapshot for another account is refused outright.
 */
export function cleanSnapshot(raw, account, now = nowSeconds()) {
  const lists = ["messages", "contacts", "reads", "tombstones", "archives"];
  if (raw?.format !== SNAPSHOT_FORMAT || raw.account !== account || lists.some(key => !Array.isArray(raw[key])) ||
      lists.reduce((sum, key) => sum + raw[key].length, 0) > MAX_RECORDS || !isTime(raw.exportedAt)) {
    throw new ProtocolError("bad_history");
  }
  if (raw.exportedAt < now - MAX_SNAPSHOT_AGE_SECONDS || raw.exportedAt > now + MAX_CLOCK_SKEW_SECONDS) {
    throw new ProtocolError("history_stale");
  }
  const keep = (list, clean) => list.map(clean).filter(Boolean);
  const snapshot = {
    format: SNAPSHOT_FORMAT, account, exportedAt: raw.exportedAt,
    messages: keep(raw.messages, message => cleanMessage(message, account)),
    contacts: keep(raw.contacts, contact => cleanContact(contact, account)),
    reads: keep(raw.reads, cleanRead),
    tombstones: keep(raw.tombstones, cleanTombstone),
    archives: keep(raw.archives, cleanArchive),
  };
  const dropped = lists.reduce((sum, key) => sum + raw[key].length - snapshot[key].length, 0);
  return { ...snapshot, dropped };
}

/** Everything this device holds that another device of the account should see. Call under the account lock. */
export async function exportHistory(vault, account) {
  const [messages, contacts, reads, tombstones, archives] = await Promise.all(
    ["message", "contact", "read", "tombstone", "archive"].map(type => vault.list(type)));
  const exportedAt = nowSeconds();
  const { dropped, ...cleaned } = cleanSnapshot(
    { format: SNAPSHOT_FORMAT, account, messages: messages.filter(message => !message.pendingMedia),
      contacts, reads, tombstones, archives, exportedAt }, account, exportedAt);
  return cleaned;
}

/**
 * Adds a cleaned snapshot to this device's vault without overwriting anything already here:
 * existing messages and contacts win, deleted messages stay deleted, read markers only move forward.
 * A contact pinned to a different identity key here is left alone; a matching one gains verification.
 * Pass only contacts already checked against the live directory (history.js does this). Imported
 * messages are marked `imported` so they raise no new-message alert.
 */
export async function mergeHistory(vault, snapshot) {
  const added = { messages: 0, contacts: 0 };
  const tombstones = new Set((await vault.list("tombstone")).map(tombstone => tombstone.id));
  for (const tombstone of snapshot.tombstones) {
    if (tombstones.has(tombstone.id)) continue;
    await vault.put("tombstone", tombstone.id, tombstone);
    tombstones.add(tombstone.id);
  }
  const present = new Set((await vault.list("message")).map(message => message.id));
  for (const message of snapshot.messages) {
    if (present.has(message.id) || tombstones.has(message.id)) continue;
    await vault.put("message", message.id, { ...message, imported: true });
    added.messages += 1;
  }
  for (const contact of snapshot.contacts) {
    const local = await vault.get("contact", contact.accountId);
    if (!local) {
      await vault.put("contact", contact.accountId, contact);
      added.contacts += 1;
    } else if (contact.verified && !local.verified && local.identityKey === contact.identityKey &&
        local.identityVersion === contact.identityVersion) {
      await vault.put("contact", contact.accountId, { ...local, verified: true });
    }
  }
  for (const read of snapshot.reads) await markRead(vault, read.peer, read.at);
  for (const archive of snapshot.archives) {
    if (!await vault.get("archive", archive.id)) await vault.put("archive", archive.id, archive);
  }
  return added;
}
