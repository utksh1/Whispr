// Read-only compatibility with the former P-256 message and password-backup formats.
// These keys are never installed as a new Whispr device identity.
const subtle = () => crypto.subtle;
const bytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const utf8 = value => new TextEncoder().encode(value);
const curve = { name: "ECDH", namedCurve: "P-256" };
const saltedVersion = "p256-hkdf-aes-gcm-v2";

async function readKeyring(backup, password) {
  if (backup?.version !== "backup-pbkdf2-aes-gcm-v1" || !password || password.length > 1024) {
    throw new Error("invalid_legacy_backup");
  }
  const material = await subtle().importKey("raw", utf8(password), "PBKDF2", false, ["deriveKey"]);
  const key = await subtle().deriveKey({ name: "PBKDF2", salt: bytes(backup.salt), iterations: 150000, hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const opened = await subtle().decrypt({ name: "AES-GCM", iv: bytes(backup.iv) }, key, bytes(backup.ciphertext));
  const data = JSON.parse(new TextDecoder().decode(opened));
  const entries = data.keyring?.length ? data.keyring : [data];
  if (entries.length > 100 || !entries.every(entry => typeof entry.publicKey === "string" && typeof entry.privateKey === "string")) {
    throw new Error("invalid_legacy_backup");
  }
  return new Map(await Promise.all(entries.map(async entry => [
    entry.publicKey, await subtle().importKey("pkcs8", bytes(entry.privateKey), curve, false, ["deriveBits"]),
  ])));
}

async function openLegacyMessage(message, keyring) {
  const { senderPublicKey, receiverPublicKey, version, direction } = message;
  if (direction !== "in" && direction !== "out") throw new Error("invalid_legacy_message");
  const ownKey = direction === "out" ? senderPublicKey : receiverPublicKey;
  const peerKey = direction === "out" ? receiverPublicKey : senderPublicKey;
  const privateKey = keyring.get(ownKey);
  if (!privateKey) throw new Error("missing_legacy_key");
  const publicKey = await subtle().importKey("raw", bytes(peerKey), curve, false, []);
  const shared = await subtle().deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const options = { name: "AES-GCM", iv: bytes(message.nonce) };
  let key;
  if (version === saltedVersion) {
    const material = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    key = await subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: bytes(message.salt),
      info: utf8("whispr-message-key") }, material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    options.additionalData = utf8(JSON.stringify({ senderPublicKey, receiverPublicKey, version }));
  } else if (version == null || version === "legacy" || version === "p256-sha256-aes-gcm-v1") {
    key = await subtle().importKey("raw", await subtle().digest("SHA-256", shared), "AES-GCM", false, ["decrypt"]);
  } else {
    throw new Error("unsupported_legacy_message");
  }
  const plaintext = await subtle().decrypt(options, key, bytes(message.ciphertext));
  return { body: new TextDecoder("utf-8", { fatal: true }).decode(plaintext), direction, sentAt: message.sentAt };
}

export async function openLegacyArchive(data, password) {
  const keyring = await readKeyring(data.backup, password);
  const conversations = [];
  let total = 0;
  for (const conversation of data.conversations) {
    if (!Array.isArray(conversation?.messages)) throw new Error("invalid_legacy_archive");
    total += conversation.messages.length;
    if (total > 10000) throw new Error("invalid_legacy_archive");
    const messages = [];
    for (const message of conversation.messages) messages.push(await openLegacyMessage(message, keyring));
    conversations.push({ title: conversation.title, messages });
  }
  return { conversations };
}


/** Convert account-scoped, exported Supabase rows without contacting the legacy deployment. */
export function normalizeLegacyRows(input) {
  const { accountId, messages, keys, backup } = input;
  if (typeof accountId !== "string" || !accountId || backup?.user_id !== accountId ||
      !Array.isArray(messages) || messages.length > 10000 || !Array.isArray(keys)) {
    throw new Error("invalid_legacy_archive");
  }
  const publicKeys = new Map(keys.map(key => [key.key_id, key.public_key]));
  const groups = new Map();
  for (const row of messages) {
    const outgoing = row.sender_id === accountId;
    if (!outgoing && row.receiver_id !== accountId) throw new Error("foreign_legacy_message");
    const participant = outgoing ? row.receiver_id : row.sender_id;
    const name = outgoing ? row.receiver_username : row.sender_username;
    if (!participant || participant === accountId || typeof name !== "string") throw new Error("invalid_legacy_message");
    let group = groups.get(participant);
    if (!group) {
      if (groups.size >= 200) throw new Error("invalid_legacy_archive");
      group = { title: name, messages: [] };
      groups.set(participant, group);
    }
    group.messages.push({
      direction: outgoing ? "out" : "in",
      sentAt: Math.floor(Date.parse(row.created_at) / 1000),
      ciphertext: row.ciphertext,
      nonce: row.nonce,
      salt: row.salt,
      version: row.version,
      senderPublicKey: publicKeys.get(row.sender_key_id),
      receiverPublicKey: publicKeys.get(row.receiver_key_id),
    });
  }
  for (const group of groups.values()) group.messages.sort((a, b) => a.sentAt - b.sentAt);
  return { format: "whispr.legacy-encrypted.v1", backup, conversations: [...groups.values()] };
}
