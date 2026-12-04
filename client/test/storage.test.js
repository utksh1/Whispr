import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import {
  buildScopedStorageKey,
  clearStoredIdentity,
  clearStoredJson,
  readStoredIdentity,
  readStoredJson,
  writeStoredIdentity,
  writeStoredJson,
} from "../src/lib/storage";

function createLocalStorageMock() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

function createIndexedDb() {
  const entries = new Map();
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    close: () => {},
    transaction: () => {
      const transaction = {
        objectStore: () => ({
          get: (key) => {
            const request = {};
            queueMicrotask(() => {
              request.result = entries.get(key);
              request.onsuccess?.();
            });
            return request;
          },
          put: (entry) => {
            entries.set(entry.id, entry);
            queueMicrotask(() => transaction.oncomplete?.());
          },
          delete: (key) => {
            entries.delete(key);
            queueMicrotask(() => transaction.oncomplete?.());
          },
        }),
      };
      return transaction;
    },
  };

  return {
    entries,
    open: () => {
      const request = { result: db };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

describe("storage helpers", () => {
  let oldWindow;
  let indexedDb;

  beforeEach(() => {
    oldWindow = globalThis.window;
    indexedDb = createIndexedDb();
    globalThis.window = {
      localStorage: createLocalStorageMock(),
      indexedDB: { open: indexedDb.open },
      crypto: webcrypto,
      btoa: (value) => Buffer.from(value, "binary").toString("base64"),
      atob: (value) => Buffer.from(value, "base64").toString("binary"),
    };
  });

  afterEach(() => {
    globalThis.window = oldWindow;
  });

  it("writes and reads legacy JSON values", () => {
    writeStoredJson("identity", { user: "alice", ready: true });
    expect(readStoredJson("identity")).toEqual({ user: "alice", ready: true });
  });

  it("returns null for missing or invalid JSON", () => {
    expect(readStoredJson("missing")).toBeNull();
    window.localStorage.setItem("broken", "not-json");
    expect(readStoredJson("broken")).toBeNull();
  });

  it("clears stored JSON keys", () => {
    writeStoredJson("token", { value: "abc" });
    clearStoredJson("token");
    expect(readStoredJson("token")).toBeNull();
  });

  it("builds scoped storage keys", () => {
    expect(buildScopedStorageKey("identity", "user-123")).toBe("identity:user-123");
    expect(buildScopedStorageKey("identity", "")).toBe("identity");
  });

  it("encrypts identity data and stores a non-extractable wrapping key", async () => {
    const identity = { publicKey: "public", privateKey: "private" };
    await writeStoredIdentity("account-1", identity);

    const entry = indexedDb.entries.get("account-1");
    expect(entry.ciphertext).not.toContain("private");
    expect(entry.key.extractable).toBe(false);
    await expect(readStoredIdentity("account-1")).resolves.toEqual(identity);
  });

  it("rejects modified ciphertext instead of returning an empty identity", async () => {
    await writeStoredIdentity("account-1", { privateKey: "private" });
    indexedDb.entries.get("account-1").ciphertext = window.btoa("modified");
    await expect(readStoredIdentity("account-1")).rejects.toBeDefined();
  });

  it("removes the device-local identity record when cleared", async () => {
    await writeStoredIdentity("account-1", { privateKey: "private" });
    await clearStoredIdentity("account-1");
    await expect(readStoredIdentity("account-1")).resolves.toBeNull();
  });
});
