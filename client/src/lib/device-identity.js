import { generateLocalIdentity, hydrateStoredIdentity, serializeIdentity } from "./crypto";
import {
  buildScopedStorageKey, clearStoredIdentity, clearStoredJson, CorruptIdentityError,
  readStoredIdentity, readStoredJson, writeStoredIdentity,
} from "./storage";

const LEGACY_KEY = "whispr-supabase-identity";

export function accountIdentityKey(accountId) {
  if (!accountId || !String(accountId).trim()) throw new Error("identity_account_required");
  return buildScopedStorageKey(LEGACY_KEY, accountId);
}

function matchingUnscopedRecord(profile) {
  const record = readStoredJson(LEGACY_KEY);
  return record?.currentKeyId && record.currentKeyId === profile?.activePublicKeyId &&
    record.publicKey && record.publicKey === profile.publicKey ? record : null;
}

export async function readAccountIdentity(accountId, profile) {
  const key = accountIdentityKey(accountId);
  const secure = await readStoredIdentity(key);
  if (secure !== null) return { record: secure, legacyKey: null };
  const scoped = readStoredJson(key);
  if (scoped) return { record: scoped, legacyKey: key };
  const unscoped = matchingUnscopedRecord(profile);
  return { record: unscoped, legacyKey: unscoped ? LEGACY_KEY : null };
}

export async function deleteAccountIdentity(accountId, profile) {
  const key = accountIdentityKey(accountId);
  const unscoped = matchingUnscopedRecord(profile);
  await clearStoredIdentity(key);
  // Do not report success if the account's plaintext copy cannot also be removed.
  window.localStorage.removeItem(key);
  if (unscoped) window.localStorage.removeItem(LEGACY_KEY);
}

export async function openAccountIdentity(accountId, profile, {
  restore, assertCurrentAccount, allowCreate = true,
} = {}) {
  const key = accountIdentityKey(accountId);
  let source;
  let available;
  let damaged = false;
  try {
    source = await readAccountIdentity(accountId, profile);
    if (source.record !== null) {
      try {
        available = await hydrateStoredIdentity(source.record, { strict: true });
      } catch (error) {
        throw new CorruptIdentityError(error);
      }
    }
  } catch (error) {
    if (!(error instanceof CorruptIdentityError)) throw error;
    if (!restore) throw error;
    damaged = true;
  }

  let recovered;
  let backupWarning = false;
  if (restore) {
    try {
      recovered = await restore();
    } catch (error) {
      if (!available) throw error;
      // A healthy local key can be used, but not to overwrite an unreadable remote backup.
      backupWarning = true;
    }
  }
  if (damaged && !recovered) {
    throw new CorruptIdentityError();
  }
  // An existing local keyring may include keys newer than a remote backup.
  const identity = available || recovered || (allowCreate ? await generateLocalIdentity() : null);
  if (!identity) return { identity: null, restored: false, backupWarning, backupPresent: false };
  if (assertCurrentAccount) await assertCurrentAccount(accountId);
  if (!available || source?.legacyKey) {
    await writeStoredIdentity(key, await serializeIdentity(identity), { replaceWrappingKey: damaged });
    if (source?.legacyKey) clearStoredJson(source.legacyKey);
    // A restored record is authoritative only after durable storage succeeds.
    if (damaged) {
      clearStoredJson(key);
      if (matchingUnscopedRecord(profile)) clearStoredJson(LEGACY_KEY);
    }
  }
  return { identity, restored: !available && Boolean(recovered), backupWarning, backupPresent: Boolean(recovered) };
}
