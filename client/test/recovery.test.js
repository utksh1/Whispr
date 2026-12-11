import { describe, expect, it } from "vitest";
import { createRecovery, readRecovery } from "../src/lib/whispr/recovery";
import { exportPrivateJwk, exportSpki, generateSigningKeyPair } from "../src/lib/whispr/keys";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";

async function recoveryFixture() {
  const identity = await generateSigningKeyPair(true);
  const local = {
    identityKey: await exportSpki(identity.publicKey),
    identityJwk: await exportPrivateJwk(identity.privateKey),
  };
  const data = { account: { id: ACCOUNT }, profile: { identityKey: local.identityKey } };
  return { local, data };
}

const fileOf = file => new File([JSON.stringify(file)], "recovery.json", { type: "application/json" });

describe("device recovery file", () => {
  it("round-trips the private identity key only through the encrypted file", async () => {
    const { local, data } = await recoveryFixture();
    const { secret, file } = await createRecovery(ACCOUNT, local);

    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(file)).not.toContain(local.identityJwk.d);
    const restored = await readRecovery(fileOf(file), secret, data);
    expect(restored).toEqual({ account: ACCOUNT, identityKey: local.identityKey, identityJwk: local.identityJwk });
  });

  it("rejects malformed files, invalid secrets, tampering, and files for another account", async () => {
    const { local, data } = await recoveryFixture();
    const { secret, file } = await createRecovery(ACCOUNT, local);

    await expect(readRecovery(null, secret, data)).rejects.toThrow("invalid_recovery_file");
    await expect(readRecovery(fileOf({ format: "wrong" }), secret, data)).rejects.toThrow("invalid_recovery_file");
    await expect(readRecovery(fileOf(file), "short", data)).rejects.toThrow("invalid_recovery_secret");
    await expect(readRecovery(fileOf(file), "A".repeat(43), data)).rejects.toMatchObject({ name: "OperationError" });

    const changed = { ...file, ct: (file.ct[0] === "A" ? "B" : "A") + file.ct.slice(1) };
    await expect(readRecovery(fileOf(changed), secret, data)).rejects.toMatchObject({ name: "OperationError" });
    await expect(readRecovery(fileOf(file), secret, { ...data, account: { id: "22222222-2222-4222-8222-222222222222" } }))
      .rejects.toThrow("identity_mismatch");
  });

  it("rejects a file whose public identity does not match the signed account profile", async () => {
    const { local, data } = await recoveryFixture();
    const { secret, file } = await createRecovery(ACCOUNT, local);
    await expect(readRecovery(fileOf(file), secret, {
      ...data, profile: { identityKey: "A".repeat(local.identityKey.length) },
    })).rejects.toThrow("identity_mismatch");
  });
});
