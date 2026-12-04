const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { chromium } = require("playwright");

async function browserFixture(t) {
  const allowed = new Set(["/crypto", "/device-identity", "/storage"]);
  const server = createServer(async (req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Whispr identity fixture</title>");
    } else if (allowed.has(req.url)) {
      const body = await readFile(join(__dirname, "../src/lib", req.url.slice(1) + ".js"));
      res.writeHead(200, { "content-type": "text/javascript" }).end(body);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const url = `http://127.0.0.1:${server.address().port}/`;
  return {
    async tab() {
      const page = await context.newPage();
      await page.goto(url);
      return page;
    },
  };
}

test("Chromium migrates plaintext once, then deletes only the intended account identity across tabs", { timeout: 20000 }, async (t) => {
  const fixture = await browserFixture(t);
  const first = await fixture.tab();
  const seeded = await first.evaluate(async () => {
    const api = await import("/device-identity");
    const crypto = await import("/crypto");
    const storage = await import("/storage");
    const a = await crypto.generateLocalIdentity();
    const profile = { activePublicKeyId: a.currentKeyId, publicKey: a.publicKey };
    const record = await crypto.serializeIdentity(a);
    storage.writeStoredJson("whispr-supabase-identity", record);
    const opened = await api.openAccountIdentity("account-a", profile);
    const b = await api.openAccountIdentity("account-b", null);
    const entry = await new Promise((resolve, reject) => {
      const request = indexedDB.open("whispr-secure-storage", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("identities", "readonly");
        tx.oncomplete = () => db.close();
        tx.onerror = () => reject(tx.error);
        const get = tx.objectStore("identities").get(api.accountIdentityKey("account-a"));
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      };
    });
    return {
      profile, a: a.currentKeyId, b: b.identity.currentKeyId,
      opened: opened.identity.currentKeyId,
      oldRemoved: localStorage.getItem("whispr-supabase-identity") === null,
      nativeKey: entry.key instanceof CryptoKey && !entry.key.extractable,
      ciphertextStored: Boolean(entry.ciphertext) && !Object.hasOwn(entry, "keyring"),
    };
  });
  assert.equal(seeded.opened, seeded.a);
  assert.notEqual(seeded.b, seeded.a);
  assert.equal(seeded.oldRemoved, true);
  assert.equal(seeded.nativeKey, true);
  assert.equal(seeded.ciphertextStored, true);

  const second = await fixture.tab();
  const observed = await second.evaluate(async (profile) => {
    const api = await import("/device-identity");
    const before = await api.readAccountIdentity("account-a", profile);
    await api.deleteAccountIdentity("account-a", profile);
    const after = await api.readAccountIdentity("account-a", profile);
    const other = await api.readAccountIdentity("account-b", null);
    return [before.record?.currentKeyId, after.record, other.record?.currentKeyId];
  }, seeded.profile);
  assert.deepEqual(observed, [seeded.a, null, seeded.b]);
  await first.reload();
  assert.equal(await first.evaluate(async (profile) => {
    const api = await import("/device-identity");
    return (await api.readAccountIdentity("account-a", profile)).record;
  }, seeded.profile), null);
});

test("Chromium preserves a damaged record until backup authentication and account validation succeed", { timeout: 20000 }, async (t) => {
  const fixture = await browserFixture(t);
  const page = await fixture.tab();
  const result = await page.evaluate(async () => {
    const api = await import("/device-identity");
    const crypto = await import("/crypto");
    const account = "account-recovery";
    const { identity } = await api.openAccountIdentity(account, null);
    const backup = await crypto.encryptIdentityBackup(identity, "browser-fixture-password");
    await new Promise((resolve, reject) => {
      const open = indexedDB.open("whispr-secure-storage", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("identities", "readwrite");
        const store = tx.objectStore("identities");
        const get = store.get(api.accountIdentityKey(account));
        tx.onerror = () => reject(tx.error);
        tx.oncomplete = () => { db.close(); resolve(); };
        get.onsuccess = () => store.put({ ...get.result, ciphertext: "not-valid-base64@" });
      };
    });
    const readError = async (operation) => {
      try { await operation(); return null; }
      catch (error) { return error.name + ":" + error.message; }
    };
    const damaged = await readError(() => api.readAccountIdentity(account, null));
    const wrongPassword = await readError(() => api.openAccountIdentity(account, null, {
      restore: () => crypto.decryptIdentityBackup(backup, "wrong-password"),
    }));
    const wrongAccount = await readError(() => api.openAccountIdentity(account, null, {
      restore: () => crypto.decryptIdentityBackup(backup, "browser-fixture-password"),
      assertCurrentAccount: () => { throw new Error("account switched"); },
    }));
    const stillDamaged = await readError(() => api.readAccountIdentity(account, null));
    const restored = await api.openAccountIdentity(account, null, {
      restore: () => crypto.decryptIdentityBackup(backup, "browser-fixture-password"),
      assertCurrentAccount: (current) => {
        if (current !== account) throw new Error("invalid account");
      },
    });
    const after = await api.readAccountIdentity(account, null);
    return { damaged, wrongPassword, wrongAccount, stillDamaged, restored: restored.restored,
      beforeKey: identity.currentKeyId, afterKey: after.record.currentKeyId };
  });
  assert.match(result.damaged, /^CorruptIdentityError:/);
  assert.ok(result.wrongPassword);
  assert.match(result.wrongAccount, /account switched/);
  assert.equal(result.stillDamaged, result.damaged);
  assert.equal(result.restored, true);
  assert.equal(result.beforeKey, result.afterKey);
});
