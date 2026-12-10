import { fromB64u, toB64u, utf8 } from "./encoding";
import { assertIdentity } from "./device";
import { normalizeLegacyRows, openLegacyArchive } from "./legacy";

const format = "whispr.recovery.v1";

async function recoveryKey(secret) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret.trim())) throw new Error("invalid_recovery_secret");
  return crypto.subtle.importKey("raw", fromB64u(secret.trim()), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function createRecovery(account, local) {
  const secret = toB64u(crypto.getRandomValues(new Uint8Array(32)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(format) },
    await recoveryKey(secret), utf8(JSON.stringify({ account, identityKey: local.identityKey, identityJwk: local.identityJwk })));
  return { secret, file: { format, iv: toB64u(iv), ct: toB64u(ct) } };
}

/** Saves an encrypted recovery file (from createRecovery) through the browser's download. */
export function downloadRecovery(file) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "whispr-recovery.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function readRecovery(file, secret, data) {
  if (!file || file.size > 16 * 1024) throw new Error("invalid_recovery_file");
  const payload = JSON.parse(await file.text());
  if (payload.format !== format || typeof payload.iv !== "string" || typeof payload.ct !== "string") {
    throw new Error("invalid_recovery_file");
  }
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(payload.iv), additionalData: utf8(format) },
    await recoveryKey(secret), fromB64u(payload.ct));
  const backup = JSON.parse(new TextDecoder().decode(bytes));
  if (backup.account !== data.account.id || backup.identityKey !== data.profile.identityKey) {
    throw new Error("identity_mismatch");
  }
  await assertIdentity(backup.identityJwk, backup.identityKey);
  return backup;
}

export async function importLegacyArchive(vault, file, password) {
  if (!file || file.size > 5 * 1024 * 1024) throw new Error("invalid_legacy_archive");
  const bytes = await file.arrayBuffer();
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  const input = parsed?.format === "whispr.legacy-supabase.v1" ? normalizeLegacyRows(parsed) : parsed;
  if (!["whispr.legacy-history.v1", "whispr.legacy-encrypted.v1"].includes(input?.format) || !Array.isArray(input.conversations) ||
      input.conversations.length > 200 || input.conversations.length < 1) throw new Error("invalid_legacy_archive");
  const data = input.format === "whispr.legacy-encrypted.v1" ? await openLegacyArchive(input, password) : input;
  let total = 0;
  const conversations = data.conversations.map(conversation => {
    if (typeof conversation?.title !== "string" || !conversation.title.trim() ||
        conversation.title.length > 160 || !Array.isArray(conversation.messages)) throw new Error("invalid_legacy_archive");
    total += conversation.messages.length;
    if (total > 10000) throw new Error("invalid_legacy_archive");
    const messages = conversation.messages.map(message => {
      if (typeof message?.body !== "string" || message.body.length > 16384 || !["in", "out"].includes(message.direction) ||
          !Number.isSafeInteger(message.sentAt) || message.sentAt < 0 || message.sentAt > 8640000000000) {
        throw new Error("invalid_legacy_archive");
      }
      return { body: message.body, direction: message.direction, sentAt: message.sentAt };
    });
    return { title: conversation.title.trim(), messages };
  });
  const id = toB64u(await crypto.subtle.digest("SHA-256", bytes));
  await vault.put("archive", id, { id, conversations, importedAt: Date.now() });
}
