/**
 * History transfer between one account's own devices (Docs/SYSTEM_DESIGN.md §8.2).
 * The sending device gzips a snapshot of its vault, splits it into parts, seals each part to the
 * target device's verified prekey and signs it. The target merges only a complete, verified transfer.
 */
import { apiRequest } from "./api";
import { ProtocolError, utf8 } from "./encoding";
import { openHistoryPart, sealHistoryPart, verifyDirectoryDevice } from "./envelope";
import { cleanSnapshot, exportHistory, MAX_SNAPSHOT_AGE_SECONDS, mergeHistory } from "./history-snapshot";
import { deviceCertStatement, nowSeconds, verifyStatement } from "./keys";

export const PART_BYTES = 128 * 1024;
const MAX_PARTS = 256;
/** The largest snapshot either side handles: the sender refuses to export more, the receiver to expand more. */
export const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const RETRY_DELAYS_MS = [1000, 3000, 10000, 30000];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_EXPANDED_BYTES) throw new ProtocolError("history_too_large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error instanceof ProtocolError ? error : new ProtocolError("bad_history");
  }
  return concat(chunks, total);
}

function concat(chunks, total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** This account's devices as the directory lists them, after checking the account identity key. */
async function ownDirectory(account, identityKey) {
  const directory = await apiRequest(`/v1/accounts/${account}/keys`);
  if (directory.accountId !== account || directory.identityKey !== identityKey) throw new Error("identity_mismatch");
  return directory.devices;
}

/** Network failures, rate limits and server errors are retried; a target already busy with other copies is not. */
const isRetryable = error => error instanceof TypeError || error?.status >= 500 ||
  (error?.status === 429 && error.code !== "history_target_busy");

async function withRetry(task, wait) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (!isRetryable(error) || attempt >= RETRY_DELAYS_MS.length) throw error;
      await wait(RETRY_DELAYS_MS[attempt]);
    }
  }
}

/** Snapshot and compress this device's history. Call under the account lock; upload afterwards without it. */
export async function prepareHistory(vault, account) {
  const snapshot = await exportHistory(vault, account);
  const json = utf8(JSON.stringify(snapshot));
  if (json.length > MAX_EXPANDED_BYTES) throw new Error("history_too_large");
  const bytes = await gzip(json);
  const count = Math.max(1, Math.ceil(bytes.length / PART_BYTES));
  if (count > MAX_PARTS) throw new Error("history_too_large");
  return { bytes, count, messages: snapshot.messages.length };
}

/**
 * Seals and uploads a prepared history to another active device of this account. `onProgress(sent, total)`
 * reports each accepted part. Transient failures are retried; anything else stops the transfer.
 */
export async function sendHistory({ account, local, keys, targetId, prepared, onProgress, wait = sleep }) {
  if (targetId === local.id) throw new Error("invalid_history_target");
  const entry = (await ownDirectory(account, local.identityKey)).find(device => device.id === targetId);
  const target = entry && await verifyDirectoryDevice(local.identityKey, account, entry);
  if (!target) throw new Error("history_target_unavailable");
  const transfer = crypto.randomUUID();
  for (let index = 0; index < prepared.count; index += 1) {
    const part = await sealHistoryPart({ account, sender: local.id, signingPrivateKey: keys.signing.privateKey, target,
      transfer, index, count: prepared.count, bytes: prepared.bytes.subarray(index * PART_BYTES, (index + 1) * PART_BYTES) });
    await withRetry(() => apiRequest(`/v1/devices/${target.id}/history`, { method: "POST", body: part }), wait);
    onProgress?.(index + 1, prepared.count);
  }
}

async function senderSigningKey(account, identityKey, senderDevice) {
  const sender = (await ownDirectory(account, identityKey)).find(device => device.id === senderDevice);
  const certified = sender && await verifyStatement(identityKey, deviceCertStatement({
    account, device: sender.id, signingKey: sender.signingKey, issuedAt: sender.certifiedAt,
  }), sender.certificate);
  if (!certified) throw new ProtocolError("history_sender_unverified");
  return sender.signingKey;
}

async function openTransfer(account, local, keys, summary) {
  const signingKey = await senderSigningKey(account, local.identityKey, summary.senderDevice);
  const prekeys = new Map(keys.prekeys.map(key => [key.prekeyId, key.keyPair]));
  const pieces = [];
  let after = -1;
  for (;;) {
    const page = await apiRequest(`/v1/devices/self/history/${summary.transfer}?after=${after}`);
    for (const { index, part } of page.parts) {
      const { header, bytes } = await openHistoryPart({ part, self: { account, device: local.id },
        senderSigningKey: signingKey, prekeys });
      if (header.transfer !== summary.transfer || header.sender !== summary.senderDevice ||
          header.count !== summary.count || header.index !== index || index !== pieces.length) {
        throw new ProtocolError("bad_history");
      }
      pieces.push(bytes);
      after = index;
    }
    if (!page.more) break;
  }
  if (pieces.length !== summary.count) throw new ProtocolError("history_incomplete");
  const expanded = await gunzip(concat(pieces));
  try {
    return cleanSnapshot(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(expanded)), account);
  } catch (error) {
    throw error instanceof ProtocolError ? error : new ProtocolError("bad_history");
  }
}

/**
 * Keeps only contacts this device does not know yet whose key and version match the live directory, so a
 * copied pin can never lock a contact out or vouch for a key the directory no longer serves.
 */
async function currentContacts(vault, contacts, wait) {
  const kept = [];
  for (const contact of contacts) {
    if (await vault.get("contact", contact.accountId)) {
      kept.push(contact);
      continue;
    }
    let directory;
    try {
      // A large copy can outrun the lookup rate limit; back off instead of failing the whole merge.
      directory = await withRetry(() => apiRequest(`/v1/accounts/${contact.accountId}/keys`), wait);
    } catch (error) {
      if (error?.status === 404) continue;
      throw error;
    }
    if (directory.accountId === contact.accountId && directory.identityKey === contact.identityKey &&
        directory.identityVersion === contact.identityVersion) {
      kept.push({ ...contact, displayName: directory.displayName, handle: directory.handle });
    }
  }
  return kept;
}

/** Forgets merged-transfer markers once a replay of that transfer would be refused as stale anyway. */
async function pruneMerged(vault, now) {
  for (const marker of await vault.list("history-transfer")) {
    if (marker.mergedAt + MAX_SNAPSHOT_AGE_SECONDS < now) await vault.remove("history-transfer", marker.id);
  }
}

/**
 * Merges every complete history transfer waiting for this device, then deletes it from the server.
 * A transfer that fails verification, is stale or was merged before is discarded; network and storage
 * failures leave it for the next sync. Call under the account lock. Returns { messages, contacts, discarded }.
 */
export async function receiveHistory(vault, account, local, keys, wait = sleep) {
  const result = { messages: 0, contacts: 0, discarded: 0 };
  const { transfers } = await apiRequest("/v1/devices/self/history");
  const now = nowSeconds();
  await pruneMerged(vault, now);
  for (const summary of transfers) {
    if (summary.received !== summary.count) continue;
    try {
      if (await vault.get("history-transfer", summary.transfer)) throw new ProtocolError("history_replayed");
      const snapshot = await openTransfer(account, local, keys, summary);
      const added = await mergeHistory(vault, { ...snapshot, contacts: await currentContacts(vault, snapshot.contacts, wait) });
      await vault.put("history-transfer", summary.transfer, { id: summary.transfer, mergedAt: now });
      result.messages += added.messages;
      result.contacts += added.contacts;
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      result.discarded += 1;
    }
    await apiRequest(`/v1/devices/self/history/${summary.transfer}`, { method: "DELETE" });
  }
  return result;
}
