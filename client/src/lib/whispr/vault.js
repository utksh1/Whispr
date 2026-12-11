import { fromB64u, toB64u, utf8 } from "./encoding.js";
import { recordCache } from "./record-cache.js";

let database;

export function withAccountLock(account, task) {
  if (!navigator.locks || !globalThis.crypto?.subtle) {
    throw new Error("secure_browser_required");
  }
  return navigator.locks.request("whispr-account-" + account, task);
}

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("whispr-v2", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("keys");
      const records = request.result.createObjectStore("records");
      records.createIndex("scope", "scope");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => { database = undefined; throw error; });
  return database;
}

async function transaction(store, mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode, { durability: "strict" });
    const request = operation(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error("vault_write_failed"));
  });
}

export async function openVault(account) {
  // Call under the account lock so concurrent tabs cannot create different vault keys.
  let key = await transaction("keys", "readonly", store => store.get(account));
  if (!key) {
    key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await transaction("keys", "readwrite", store => store.add(key, account));
  }
  const makeScope = type => JSON.stringify([account, type]);
  const makeKey = (type, id) => JSON.stringify([account, type, id]);
  const cache = recordCache();

  async function decode(data, storageKey) {
    const bytes = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: fromB64u(data.iv), additionalData: utf8(storageKey),
    }, key, fromB64u(data.ct));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  return {
    getKeys: id => transaction("keys", "readonly", store => store.get([account, id])),
    putKeys: (id, value) => transaction("keys", "readwrite", store => store.put(value, [account, id])),
    async get(type, id) {
      const storageKey = makeKey(type, id);
      const row = await transaction("records", "readonly", store => store.get(storageKey));
      return row ? cache.read(type, row, stored => decode(stored, storageKey)) : undefined;
    },
    async list(type) {
      const rows = await transaction("records", "readonly", store => store.index("scope").getAll(makeScope(type)));
      return cache.list(type, rows, row => decode(row, makeKey(type, row.id)));
    },
    async put(type, id, value) {
      const storageKey = makeKey(type, id);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(storageKey) },
        key, utf8(JSON.stringify(value)));
      const row = { id, scope: makeScope(type), iv: toB64u(iv), ct: toB64u(ct) };
      await transaction("records", "readwrite", store => store.put(row, storageKey));
      cache.remember(type, id, row.iv, value);
    },
    /** Binary records (media). Stored as raw ciphertext, not base64, so large files are not inflated. */
    async getBytes(type, id) {
      const storageKey = makeKey(type, id);
      const row = await transaction("records", "readonly", store => store.get(storageKey));
      if (!row?.bin) return undefined;
      return new Uint8Array(await crypto.subtle.decrypt({
        name: "AES-GCM", iv: fromB64u(row.iv), additionalData: utf8(storageKey),
      }, key, row.bin));
    },
    async putBytes(type, id, bytes) {
      const storageKey = makeKey(type, id);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const bin = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(storageKey) }, key, bytes);
      await transaction("records", "readwrite", store => store.put({ id, scope: makeScope(type), iv: toB64u(iv), bin },
        storageKey));
    },
    /** Commit the outbox record and its encrypted file together, or remove the file when upload completes. */
    async putOutboxMessage(message, bytes) {
      const id = message.id;
      const messageKey = makeKey("message", id);
      const mediaKey = makeKey("outbox-media", id);
      const messageIv = crypto.getRandomValues(new Uint8Array(12));
      const mediaIv = bytes ? crypto.getRandomValues(new Uint8Array(12)) : null;
      const [ct, bin] = await Promise.all([
        crypto.subtle.encrypt({ name: "AES-GCM", iv: messageIv, additionalData: utf8(messageKey) },
          key, utf8(JSON.stringify(message))),
        bytes ? crypto.subtle.encrypt({ name: "AES-GCM", iv: mediaIv, additionalData: utf8(mediaKey) }, key, bytes) : null,
      ]);
      const row = { id, scope: makeScope("message"), iv: toB64u(messageIv), ct: toB64u(ct) };
      await transaction("records", "readwrite", store => {
        if (bytes) store.put({ id, scope: makeScope("outbox-media"), iv: toB64u(mediaIv), bin }, mediaKey);
        else store.delete(mediaKey);
        return store.put(row, messageKey);
      });
      cache.remember("message", id, row.iv, message);
    },
    async remove(type, id) {
      await transaction("records", "readwrite", store => store.delete(makeKey(type, id)));
      cache.forget(type, id);
    },
  };
}
