import { fromB64u, toB64u, utf8 } from "./encoding.js";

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
      return row ? decode(row, storageKey) : undefined;
    },
    async list(type) {
      const rows = await transaction("records", "readonly", store => store.index("scope").getAll(makeScope(type)));
      return Promise.all(rows.map(row => decode(row, makeKey(type, row.id))));
    },
    async put(type, id, value) {
      const storageKey = makeKey(type, id);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(storageKey) },
        key, utf8(JSON.stringify(value)));
      await transaction("records", "readwrite", store => store.put({
        id, scope: makeScope(type), iv: toB64u(iv), ct: toB64u(ct),
      }, storageKey));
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
    remove: (type, id) => transaction("records", "readwrite", store => store.delete(makeKey(type, id))),
  };
}
