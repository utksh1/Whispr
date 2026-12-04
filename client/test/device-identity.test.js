import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountIdentityKey, deleteAccountIdentity, openAccountIdentity, readAccountIdentity } from "../src/lib/device-identity";
import * as storage from "../src/lib/storage";
import * as crypto from "../src/lib/crypto";

vi.mock("../src/lib/crypto", () => ({
  generateLocalIdentity: vi.fn(),
  hydrateStoredIdentity: vi.fn(),
  serializeIdentity: vi.fn(),
}));
vi.mock("../src/lib/storage", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual, readStoredIdentity: vi.fn(), writeStoredIdentity: vi.fn(),
    clearStoredIdentity: vi.fn(), readStoredJson: vi.fn(), clearStoredJson: vi.fn(),
  };
});

const secureKey = accountIdentityKey("account-a");
const otherKey = accountIdentityKey("account-b");
const profile = { activePublicKeyId: "key-a", publicKey: "public-a" };
const legacy = { currentKeyId: "key-a", publicKey: "public-a", privateKey: "test" };
const identity = { currentKeyId: "key-a" };

beforeEach(() => {
  vi.resetAllMocks();
  storage.readStoredIdentity.mockResolvedValue(null);
  storage.readStoredJson.mockReturnValue(null);
  crypto.hydrateStoredIdentity.mockResolvedValue(identity);
  crypto.serializeIdentity.mockResolvedValue(legacy);
});

afterEach(() => vi.unstubAllGlobals());

describe("account-owned identity", () => {
  it("prefers the encrypted records and never falls back to a different account's legacy key", async () => {
    storage.readStoredIdentity.mockImplementation(async (key) => key === secureKey ? legacy : null);
    storage.readStoredJson.mockImplementation((key) => key === "whispr-supabase-identity" ? legacy : null);
    expect(await readAccountIdentity("account-a", profile)).toEqual({ record: legacy, legacyKey: null });
    expect(await readAccountIdentity("account-b", { activePublicKeyId: "key-b", publicKey: "public-b" }))
      .toEqual({ record: null, legacyKey: null });
    expect(storage.readStoredIdentity.mock.calls.map(([key]) => key)).toEqual([secureKey, otherKey]);
  });

  it("preserves corrupted storage when no authenticated recovery is available", async () => {
    storage.readStoredIdentity.mockRejectedValue(new storage.CorruptIdentityError());
    await expect(openAccountIdentity("account-a", profile)).rejects.toBeInstanceOf(storage.CorruptIdentityError);
    await expect(openAccountIdentity("account-a", profile, { restore: async () => null }))
      .rejects.toBeInstanceOf(storage.CorruptIdentityError);
    expect(storage.writeStoredIdentity).not.toHaveBeenCalled();
    expect(storage.clearStoredIdentity).not.toHaveBeenCalled();
  });

  it("replaces corrupted wrapping material only after a recovered identity is authenticated and available", async () => {
    storage.readStoredIdentity.mockRejectedValue(new storage.CorruptIdentityError());
    const assertCurrentAccount = vi.fn();
    expect(await openAccountIdentity("account-a", profile, { restore: async () => identity, assertCurrentAccount }))
      .toMatchObject({ identity, restored: true, backupPresent: true });
    expect(assertCurrentAccount).toHaveBeenCalledWith("account-a");
    expect(storage.writeStoredIdentity).toHaveBeenCalledWith(secureKey, legacy, { replaceWrappingKey: true });
  });

  it("does not write recovered keys after the authenticated account changes", async () => {
    const assertCurrentAccount = vi.fn().mockRejectedValue(new Error("identity_account_changed"));
    await expect(openAccountIdentity("account-a", profile, { restore: async () => identity, assertCurrentAccount }))
      .rejects.toThrow("identity_account_changed");
    expect(storage.writeStoredIdentity).not.toHaveBeenCalled();
  });

  it("does not create new keys for an existing account with no local copy or backup", async () => {
    expect(await openAccountIdentity("account-a", profile, { allowCreate: false, restore: async () => null }))
      .toMatchObject({ identity: null, restored: false });
    expect(crypto.generateLocalIdentity).not.toHaveBeenCalled();
    expect(storage.writeStoredIdentity).not.toHaveBeenCalled();
  });

  it("does not overwrite local or remote backup material on an unreadable remote backup", async () => {
    storage.readStoredIdentity.mockResolvedValue(legacy);
    expect(await openAccountIdentity("account-a", profile, { restore: async () => { throw Error("wrong password"); } }))
      .toMatchObject({ identity, backupWarning: true, restored: false });
    expect(storage.writeStoredIdentity).not.toHaveBeenCalled();
  });

  it("removes persistent copies for only the selected account and its matching unscoped copy", async () => {
    const removeItem = vi.fn();
    vi.stubGlobal("window", { localStorage: { removeItem } });
    storage.readStoredJson.mockReturnValue(legacy);
    await deleteAccountIdentity("account-b", { activePublicKeyId: "key-b", publicKey: "public-b" });
    expect(storage.clearStoredIdentity).toHaveBeenCalledWith(otherKey);
    expect(removeItem.mock.calls).toEqual([[otherKey]]);
    await deleteAccountIdentity("account-a", profile);
    expect(storage.clearStoredIdentity).toHaveBeenLastCalledWith(secureKey);
    expect(removeItem.mock.calls).toEqual([[otherKey], [secureKey], ["whispr-supabase-identity"]]);
  });
});
