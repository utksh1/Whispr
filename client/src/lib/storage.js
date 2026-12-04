export class CorruptIdentityError extends Error {
  constructor(cause) {
    super("Stored device identity could not be read.", { cause });
    this.name = "CorruptIdentityError";
  }
}

function openIdentityDb() {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open("whispr-secure-storage", 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("identities")) {
        db.createObjectStore("identities", { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("identity_storage_open_failed"));
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("identity_storage_request_failed"));
  });
}

function toBase64(value) {
  const bytes = new Uint8Array(value);
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return window.btoa(binary);
}

function fromBase64(value) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function readStoredIdentity(key) {
  if (typeof window === "undefined" || !window.indexedDB) {
    throw new Error("secure_identity_storage_unavailable");
  }

  const db = await openIdentityDb();
  try {
    const transaction = db.transaction("identities", "readonly");
    const entry = await requestValue(transaction.objectStore("identities").get(key));
    if (!entry) return null;

    try {
      const plaintext = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(entry.iv) },
        entry.key,
        fromBase64(entry.ciphertext)
      );
      return JSON.parse(new TextDecoder().decode(plaintext));
    } catch (error) {
      throw new CorruptIdentityError(error);
    }
  } finally {
    db.close();
  }
}

export async function writeStoredIdentity(key, value, { replaceWrappingKey = false } = {}) {
  if (typeof window === "undefined" || !window.indexedDB) {
    throw new Error("secure_identity_storage_unavailable");
  }

  const db = await openIdentityDb();
  try {
    const readTransaction = db.transaction("identities", "readonly");
    const existing = await requestValue(readTransaction.objectStore("identities").get(key));
    const wrappingKey = (!replaceWrappingKey && existing?.key) || await window.crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      wrappingKey,
      new TextEncoder().encode(JSON.stringify(value))
    );

    const writeTransaction = db.transaction("identities", "readwrite");
    writeTransaction.objectStore("identities").put({
      id: key,
      key: wrappingKey,
      iv: toBase64(iv),
      ciphertext: toBase64(ciphertext),
    });
    await new Promise((resolve, reject) => {
      writeTransaction.oncomplete = resolve;
      writeTransaction.onerror = () => reject(writeTransaction.error || new Error("identity_storage_write_failed"));
      writeTransaction.onabort = () => reject(writeTransaction.error || new Error("identity_storage_write_aborted"));
    });
  } finally {
    db.close();
  }
}

export async function clearStoredIdentity(key) {
  if (typeof window === "undefined" || !window.indexedDB) {
    throw new Error("secure_identity_storage_unavailable");
  }

  const db = await openIdentityDb();
  try {
    const transaction = db.transaction("identities", "readwrite");
    transaction.objectStore("identities").delete(key);
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("identity_storage_delete_failed"));
      transaction.onabort = () => reject(transaction.error || new Error("identity_storage_delete_aborted"));
    });
  } finally {
    db.close();
  }
}

export function readStoredJson(key) {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const rawValue = window.localStorage.getItem(key);
    return rawValue ? JSON.parse(rawValue) : null;
  } catch {
    return null;
  }
}

export function writeStoredJson(key, value) {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(key, JSON.stringify(value));
}

export function clearStoredJson(key) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.removeItem(key);
  } catch {
    // Secure IndexedDB persistence remains the source of truth.
  }
}

export function buildScopedStorageKey(baseKey, scope) {
  const safeScope = String(scope || "").trim();
  return safeScope ? `${baseKey}:${safeScope}` : baseKey;
}
