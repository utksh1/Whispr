import { describe, expect, it } from "vitest";
import { importLegacyArchive } from "../src/lib/whispr/recovery";

const b64 = data => Buffer.from(data).toString("base64");
const utf8 = text => new TextEncoder().encode(text);
const curve = { name: "ECDH", namedCurve: "P-256" };

async function legacyExport(password) {
  const sender = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const receiver = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const senderPublicKey = b64(await crypto.subtle.exportKey("raw", sender.publicKey));
  const receiverPublicKey = b64(await crypto.subtle.exportKey("raw", receiver.publicKey));
  const privateKey = b64(await crypto.subtle.exportKey("pkcs8", sender.privateKey));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const passwordKey = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveKey"]);
  const backupKey = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" },
    passwordKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const backup = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, backupKey, utf8(JSON.stringify({
    publicKey: senderPublicKey, privateKey,
  })));

  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: receiver.publicKey }, sender.privateKey, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", salt, info: utf8("whispr-message-key"), hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const version = "p256-hkdf-aes-gcm-v2";
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce,
    additionalData: utf8(JSON.stringify({ senderPublicKey, receiverPublicKey, version })) }, key, utf8("Legacy message"));

  return {
    format: "whispr.legacy-supabase.v1", accountId: "alice",
    backup: { user_id: "alice", version: "backup-pbkdf2-aes-gcm-v1", ciphertext: b64(backup), iv: b64(iv), salt: b64(salt) },
    keys: [{ key_id: "a", public_key: senderPublicKey }, { key_id: "b", public_key: receiverPublicKey }],
    messages: [{ sender_id: "alice", receiver_id: "bob", receiver_username: "Bob", sender_key_id: "a", receiver_key_id: "b",
      version, ciphertext: b64(ciphertext), nonce: b64(nonce), salt: b64(salt), created_at: "2026-01-01T00:00:00Z" }],
  };
}

describe("legacy migration", () => {
  it("decrypts the old export locally and saves only a read-only archive", async () => {
    const data = await legacyExport("old password");
    const writes = [];
    const vault = { put: (...args) => writes.push(args) };
    await importLegacyArchive(vault, new Blob([JSON.stringify(data)]), "old password");
    expect(writes).toHaveLength(1);
    const [type, , archive] = writes[0];
    expect(type).toBe("archive");
    expect(archive.conversations[0]).toEqual({
      title: "Bob", messages: [{ body: "Legacy message", direction: "out", sentAt: 1767225600 }],
    });
    expect(JSON.stringify(archive)).not.toContain(data.backup.ciphertext);
  });

  it("commits nothing on a wrong password or a foreign account row", async () => {
    const data = await legacyExport("old password");
    const vault = { put: () => { throw new Error("unexpected_write"); } };
    await expect(importLegacyArchive(vault, new Blob([JSON.stringify(data)]), "wrong password")).rejects.toMatchObject({ name: "OperationError" });
    data.messages[0].sender_id = "other";
    await expect(importLegacyArchive(vault, new Blob([JSON.stringify(data)]), "old password")).rejects.toThrow("foreign_legacy_message");
  });
});
