import { apiRequest } from "./api";
import { openPairing, sealPairing } from "./envelope";
import {
  certifyDevice, deviceCertStatement, deviceProofStatement, exportPrivateJwk, exportSpki,
  generatePrekey, generateSigningKeyPair, importSigningPrivateJwk, nowSeconds, pairingCode,
  PREKEY_LIFETIME_SECONDS, PREKEY_RETAIN_SECONDS, PREKEY_ROTATE_SECONDS, prekeyStatement,
  signPrekeyBundle, signStatement, verifyStatement,
} from "./keys";

const post = (path, body, signal) => apiRequest(path, { method: "POST", body, signal });

async function prove(account, local, keys) {
  const { challenge } = await post("/v1/devices/challenge", {});
  return signStatement(keys.signing.privateKey, deviceProofStatement({ account, device: local.id, challenge }));
}

export async function assertIdentity(jwk, identityKey) {
  const privateKey = await importSigningPrivateJwk(jwk);
  const statement = { t: "whispr.local-key-check", nonce: crypto.randomUUID() };
  const signature = await signStatement(privateKey, statement);
  if (!await verifyStatement(identityKey, statement, signature)) throw new Error("identity_mismatch");
  return privateKey;
}

export async function registerDevice(vault, data, mode, label, recovery) {
  const account = data.account.id;
  const publishedKey = data.profile.identityKey;
  let local = await vault.get("device", "current");
  if (!local || local.enrolled || local.mode !== mode) {
    const signing = await generateSigningKeyPair();
    const prekey = await generatePrekey(1);
    const id = crypto.randomUUID();
    let identityKey = publishedKey;
    let identityJwk = recovery?.identityJwk;
    if (mode === "first" || mode === "reset") {
      const identity = await generateSigningKeyPair(true);
      identityKey = await exportSpki(identity.publicKey);
      identityJwk = await exportPrivateJwk(identity.privateKey);
    }
    local = { id, mode, label, identityKey, identityJwk, signingKey: await exportSpki(signing.publicKey), enrolled: false };
    await vault.putKeys(id, { signing, current: 1, prekeys: [prekey] });
    await vault.put("device", "current", local);
  }
  const keys = await vault.getKeys(local.id);
  const proof = await prove(account, local, keys);
  const prekey = await bundle(account, local.id, keys, keys.prekeys[0]);
  const body = { mode, device: { id: local.id, label: local.label, signingKey: local.signingKey }, prekey, proof };
  if (mode !== "pair") {
    if (mode === "recover" && local.identityKey !== publishedKey) throw new Error("identity_mismatch");
    const privateKey = await assertIdentity(local.identityJwk, local.identityKey);
    body.identityKey = local.identityKey;
    body.certificate = await certifyDevice(privateKey, { account, device: local.id, signingKey: local.signingKey });
    if (mode === "reset") body.confirm = "reset-identity";
  }
  await post("/v1/devices", body);
  await vault.put("device", "current", { ...local, enrolled: true });
}

export async function bindDevice(data, local, keys) {
  const proof = await prove(data.account.id, local, keys);
  return post("/v1/devices/bind", { deviceId: local.id, proof });
}

async function bundle(account, id, keys, prekey) {
  return signPrekeyBundle(keys.signing.privateKey, {
    account, device: id, prekeyId: prekey.prekeyId, prekey: prekey.prekey,
    revision: prekey.prekeyId, expiresAt: prekey.createdAt + PREKEY_LIFETIME_SECONDS,
  });
}

export async function rotatePrekey(vault, account, local) {
  let keys = await vault.getKeys(local.id);
  const now = nowSeconds();
  const current = keys.prekeys.find(key => key.prekeyId === keys.current);
  if (!keys.pending && current.createdAt + PREKEY_ROTATE_SECONDS <= now) {
    const fresh = await generatePrekey(keys.current + 1);
    keys = { ...keys, pending: fresh.prekeyId, prekeys: [...keys.prekeys, fresh] };
    await vault.putKeys(local.id, keys);
  }
  if (keys.pending) {
    const fresh = keys.prekeys.find(key => key.prekeyId === keys.pending);
    try {
      await apiRequest("/v1/devices/self/prekey", { method: "PUT", body: await bundle(account, local.id, keys, fresh) });
    } catch (error) {
      if (error.code !== "stale_prekey_revision") throw error;
      const { devices } = await apiRequest("/v1/devices");
      const server = devices.find(device => device.id === local.id);
      if (server?.revision !== fresh.prekeyId || server.prekey !== fresh.prekey) throw error;
    }
    keys = { ...keys, current: fresh.prekeyId, pending: null,
      prekeys: keys.prekeys.map(key => key.prekeyId === current.prekeyId ? { ...key, retiredAt: now } : key) };
    await vault.putKeys(local.id, keys);
  }
  const retained = keys.prekeys.filter(key => !key.retiredAt || key.retiredAt + PREKEY_RETAIN_SECONDS > now);
  if (retained.length !== keys.prekeys.length) {
    keys = { ...keys, prekeys: retained };
    await vault.putKeys(local.id, keys);
  }
  return keys;
}

export async function approveDevice(account, local, keys, target, code) {
  if (target.status !== "pending" || await pairingCode(target.signingKey) !== code.trim()) {
    throw new Error("pairing_code_mismatch");
  }
  const prekey = { account, device: target.id, prekeyId: target.prekeyId, prekey: target.prekey,
    revision: target.revision, expiresAt: target.expiresAt };
  if (target.expiresAt <= nowSeconds() ||
    !await verifyStatement(target.signingKey, prekeyStatement(prekey), target.prekeySignature)) {
    throw new Error("invalid_pairing_key");
  }
  const identity = await assertIdentity(local.identityJwk, local.identityKey);
  const certificate = await certifyDevice(identity, { account, device: target.id, signingKey: target.signingKey });
  const transfer = await sealPairing({ account, device: target.id, approver: local.id,
    approverSigningKey: keys.signing.privateKey, prekeyId: target.prekeyId, prekey: target.prekey,
    identityJwk: local.identityJwk });
  await post("/v1/devices/" + target.id + "/approve", { certificate, transfer });
}

export async function finishPairing(vault, data, local, keys) {
  const account = data.account.id;
  if (local.identityKey !== data.profile.identityKey) throw new Error("identity_mismatch");
  if (!local.identityJwk) {
    const { transfer, approver } = await apiRequest("/v1/devices/self/pairing");
    if (!await verifyStatement(local.identityKey, deviceCertStatement({
      account, device: approver.id, signingKey: approver.signingKey, issuedAt: approver.certifiedAt,
    }), approver.certificate)) throw new Error("invalid_approver");
    const prekey = keys.prekeys.find(key => key.prekeyId === 1);
    const identityJwk = await openPairing({ account, device: local.id, approver: approver.id,
      approverSigningKey: approver.signingKey, prekeyId: prekey.prekeyId, keyPair: prekey.keyPair, transfer });
    await assertIdentity(identityJwk, local.identityKey);
    local = { ...local, identityJwk, confirmPairing: true };
    await vault.put("device", "current", local);
  }
  if (local.confirmPairing) {
    await apiRequest("/v1/devices/self/pairing", { method: "DELETE" });
    local = { ...local, confirmPairing: false };
    await vault.put("device", "current", local);
  }
  return local;
}
