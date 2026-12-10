import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sealHistoryPart } from "../src/lib/whispr/envelope";
import { MAX_EXPANDED_BYTES, PART_BYTES, prepareHistory, receiveHistory, sendHistory } from "../src/lib/whispr/history";
import { cleanSnapshot, MAX_SNAPSHOT_AGE_SECONDS, mergeHistory, SNAPSHOT_FORMAT } from "../src/lib/whispr/history-snapshot";
import {
  certifyDevice, exportSpki, generatePrekey, generateSigningKeyPair, nowSeconds, PREKEY_LIFETIME_SECONDS, signPrekeyBundle,
} from "../src/lib/whispr/keys";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const PEER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const SPKI = "A".repeat(122);
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** An in-memory vault with the same interface as openVault(). */
function memoryVault(seed = {}) {
  const rows = new Map(Object.entries(seed).flatMap(([type, list]) =>
    list.map(record => [`${type}:${record.id ?? record.accountId ?? record.peer}`, structuredClone(record)])));
  return {
    rows,
    async get(type, id) { return structuredClone(rows.get(`${type}:${id}`)); },
    async list(type) { return [...rows].filter(([key]) => key.startsWith(type + ":")).map(([, value]) => structuredClone(value)); },
    async put(type, id, value) { rows.set(`${type}:${id}`, structuredClone(value)); },
    async remove(type, id) { rows.delete(`${type}:${id}`); },
  };
}

const incoming = (id, extra = {}) => ({ id, peer: PEER, body: "hi " + id, sentAt: 100, receivedAt: 101, sender: PEER,
  sourceDevice: uuid(90), direction: "in", status: "received", ...extra });
const outgoing = (id, extra = {}) => ({ id, peer: PEER, body: "yo " + id, sentAt: 100, device: uuid(1), direction: "out",
  status: "delivered", identityKey: SPKI, identityVersion: 1, ...extra });
const contact = extra => ({ accountId: PEER, displayName: "Bob", handle: "bob", identityKey: SPKI, identityVersion: 1,
  verified: true, ...extra });
const raw = (extra = {}) => ({ format: SNAPSHOT_FORMAT, account: ACCOUNT, messages: [], contacts: [], reads: [],
  tombstones: [], archives: [], exportedAt: nowSeconds(), ...extra });
const randomBody = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(3000))));

describe("history snapshot", () => {
  it("rebuilds records from known fields, normalises outgoing state and drops malformed ones", () => {
    const snapshot = cleanSnapshot(raw({
      messages: [
        incoming(uuid(10), { extra: "ignored" }),
        outgoing(uuid(11), { status: "failed", failure: "identity_changed" }),
        outgoing(uuid(12), { status: "expired" }),
        outgoing(uuid(15), { status: "queued" }),
        outgoing(uuid(16), { status: "accepted" }),
        { ...incoming(uuid(13)), sender: OTHER }, // incoming must come from the peer
        { ...incoming(uuid(14)), peer: ACCOUNT }, // never a conversation with yourself
        { id: "not-a-uuid" },
      ],
      contacts: [contact(), contact({ accountId: ACCOUNT }), contact({ accountId: OTHER, handle: "No Caps" })],
      reads: [{ peer: PEER, at: 200 }, { peer: PEER, at: -1 }],
    }), ACCOUNT);
    expect(snapshot.messages).toEqual([
      { id: uuid(10), body: "hi " + uuid(10), peer: PEER, sentAt: 100, receivedAt: 101, direction: "in", sender: PEER,
        sourceDevice: uuid(90), status: "received" },
      { id: uuid(11), body: "yo " + uuid(11), peer: PEER, sentAt: 100, direction: "out", sender: ACCOUNT,
        sourceDevice: uuid(1), status: "elsewhere_failed" },
      { id: uuid(12), body: "yo " + uuid(12), peer: PEER, sentAt: 100, direction: "out", sender: ACCOUNT,
        sourceDevice: uuid(1), status: "expired" },
      { id: uuid(15), body: "yo " + uuid(15), peer: PEER, sentAt: 100, direction: "out", sender: ACCOUNT,
        sourceDevice: uuid(1), status: "elsewhere_queued" },
      { id: uuid(16), body: "yo " + uuid(16), peer: PEER, sentAt: 100, direction: "out", sender: ACCOUNT,
        sourceDevice: uuid(1), status: "synced" },
    ]);
    expect(snapshot.contacts).toHaveLength(1);
    expect(snapshot.reads).toEqual([{ peer: PEER, at: 200 }]);
    expect(snapshot.dropped).toBe(6);
  });

  it("refuses a snapshot for another account", () => {
    expect(() => cleanSnapshot(raw({ account: OTHER }), ACCOUNT)).toThrow("bad_history");
    expect(() => cleanSnapshot({ ...raw(), messages: "x" }, ACCOUNT)).toThrow("bad_history");
    expect(() => cleanSnapshot(raw({ exportedAt: undefined }), ACCOUNT)).toThrow("bad_history");
  });

  it("refuses a stale snapshot, or one dated in the future, so an old copy cannot be replayed", () => {
    const now = nowSeconds();
    expect(() => cleanSnapshot(raw({ exportedAt: now - MAX_SNAPSHOT_AGE_SECONDS - 1 }), ACCOUNT, now)).toThrow("history_stale");
    expect(() => cleanSnapshot(raw({ exportedAt: now + 3600 }), ACCOUNT, now)).toThrow("history_stale");
    expect(cleanSnapshot(raw({ exportedAt: now - 60 }), ACCOUNT, now).exportedAt).toBe(now - 60);
  });

  it("merges without overwriting, keeps deletions, and only moves read markers forward", async () => {
    const vault = memoryVault({
      message: [{ ...incoming(uuid(20)), body: "local copy wins" }],
      tombstone: [{ id: uuid(21), peer: PEER, deletedAt: 300 }],
      contact: [contact({ verified: false, displayName: "Bobby" })],
      read: [{ peer: PEER, at: 500 }],
    });
    const snapshot = cleanSnapshot(raw({
      messages: [incoming(uuid(20)), incoming(uuid(21)), incoming(uuid(22)), incoming(uuid(23))],
      tombstones: [{ id: uuid(23), peer: PEER, deletedAt: 300 }],
      contacts: [contact(), contact({ accountId: OTHER, handle: "carol", identityKey: "B".repeat(122) })],
      reads: [{ peer: PEER, at: 400 }],
    }), ACCOUNT);
    expect(await mergeHistory(vault, snapshot)).toEqual({ messages: 1, contacts: 1 });
    expect((await vault.get("message", uuid(20))).body).toBe("local copy wins");
    expect(await vault.get("message", uuid(21))).toBeUndefined();
    expect(await vault.get("message", uuid(23))).toBeUndefined();
    expect(await vault.get("message", uuid(22))).toMatchObject({ imported: true }); // copied messages raise no alert
    expect(await vault.get("contact", PEER)).toMatchObject({ displayName: "Bobby", verified: true });
    expect(await vault.get("read", PEER)).toEqual({ peer: PEER, at: 500 });
  });

  it("does not mark a contact verified when this device pinned a different identity", async () => {
    const vault = memoryVault({ contact: [contact({ verified: false, identityKey: "C".repeat(122) })] });
    await mergeHistory(vault, cleanSnapshot(raw({ contacts: [contact()] }), ACCOUNT));
    expect(await vault.get("contact", PEER)).toMatchObject({ verified: false, identityKey: "C".repeat(122) });
  });
});

/** A signed directory entry for one device of ACCOUNT, as GET /v1/accounts/:id/keys returns it. */
async function makeDevice(identity, id) {
  const signing = await generateSigningKeyPair();
  const signingKey = await exportSpki(signing.publicKey);
  const prekey = await generatePrekey(1);
  const certificate = await certifyDevice(identity.privateKey, { account: ACCOUNT, device: id, signingKey });
  const bundle = await signPrekeyBundle(signing.privateKey, { account: ACCOUNT, device: id, prekeyId: 1,
    prekey: prekey.prekey, revision: 1, expiresAt: nowSeconds() + PREKEY_LIFETIME_SECONDS });
  return {
    local: { id },
    keys: { signing, prekeys: [prekey] },
    entry: { id, signingKey, certificate: certificate.signature, certifiedAt: certificate.issuedAt, prekeyId: 1,
      prekey: prekey.prekey, revision: 1, expiresAt: bundle.expiresAt, prekeySignature: bundle.signature },
  };
}

/** Just enough of the history and directory API, kept in memory. Pages hold two parts to exercise paging. */
function fakeServer(directory, contacts = {}) {
  const parts = new Map();
  const json = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
  const ofTransfer = transfer => [...parts.values()].filter(part => part.header.transfer === transfer)
    .sort((a, b) => a.header.index - b.header.index);
  return {
    parts,
    fetch: vi.fn(async (url, init = {}) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === `/v1/accounts/${ACCOUNT}/keys`) return json(directory());
      const contactId = pathname.match(/^\/v1\/accounts\/([0-9a-f-]{36})\/keys$/)?.[1];
      if (contactId) return contacts[contactId] ? json(contacts[contactId]) : json({ error: "not_found" }, 404);
      if (/^\/v1\/devices\/[0-9a-f-]{36}\/history$/.test(pathname)) {
        const part = JSON.parse(init.body);
        parts.set(`${part.header.transfer}:${part.header.index}`, part);
        return json({ received: ofTransfer(part.header.transfer).length, count: part.header.count }, 202);
      }
      if (pathname === "/v1/devices/self/history") {
        const transfers = [...new Set([...parts.values()].map(part => part.header.transfer))].map(transfer => {
          const list = ofTransfer(transfer);
          return { transfer, senderDevice: list[0].header.sender, count: list[0].header.count, received: list.length };
        });
        return json({ transfers });
      }
      const transfer = pathname.match(/^\/v1\/devices\/self\/history\/([0-9a-f-]{36})$/)?.[1];
      if (transfer && init.method === "DELETE") {
        for (const part of ofTransfer(transfer)) parts.delete(`${transfer}:${part.header.index}`);
        return json(null, 204);
      }
      if (transfer) {
        const rest = ofTransfer(transfer).filter(part => part.header.index > Number(searchParams.get("after")));
        return json({ parts: rest.slice(0, 2).map(part => ({ index: part.header.index, part })), more: rest.length > 2 });
      }
      return json({ error: "not_found" }, 404);
    }),
  };
}

describe("history transfer", () => {
  let identity, identityKey, laptop, phone;
  beforeAll(async () => {
    identity = await generateSigningKeyPair(true);
    identityKey = await exportSpki(identity.publicKey);
    laptop = await makeDevice(identity, uuid(1));
    phone = await makeDevice(identity, uuid(2));
  });
  afterEach(() => vi.unstubAllGlobals());

  const withIdentity = device => ({ ...device.local, identityKey });
  const ownDirectory = (...devices) => () => ({ accountId: ACCOUNT, identityKey, devices: devices.map(d => d.entry) });
  const bobDirectory = (extra = {}) => ({ accountId: PEER, displayName: "Bob", handle: "bob", identityKey: SPKI,
    identityVersion: 1, devices: [], ...extra });
  const send = (from, prepared, extra = {}) => sendHistory({ account: ACCOUNT, local: withIdentity(from), keys: from.keys,
    targetId: phone.local.id, prepared, wait: async () => {}, ...extra });

  it("moves compressed, multi-part history to a new device, verified end to end", async () => {
    const server = fakeServer(ownDirectory(laptop, phone), { [PEER]: bobDirectory() });
    vi.stubGlobal("fetch", server.fetch);
    // Random bodies do not compress, so this history spans several parts.
    const messages = Array.from({ length: 120 }, (_, i) => incoming(uuid(1000 + i), { body: randomBody() }));
    const prepared = await prepareHistory(memoryVault({ message: messages, contact: [contact()] }), ACCOUNT);
    expect(prepared.count).toBeGreaterThan(2);
    expect(prepared.bytes.length).toBeLessThanOrEqual(prepared.count * PART_BYTES);

    const progress = [];
    await send(laptop, prepared, { onProgress: sent => progress.push(sent) });
    expect(progress).toEqual(Array.from({ length: prepared.count }, (_, i) => i + 1));
    expect(JSON.stringify([...server.parts.values()])).not.toContain(messages[0].body.slice(0, 40));

    const target = memoryVault();
    expect(await receiveHistory(target, ACCOUNT, withIdentity(phone), phone.keys))
      .toEqual({ messages: 120, contacts: 1, discarded: 0 });
    expect((await target.get("message", uuid(1005))).body).toBe(messages[5].body);
    expect(server.parts.size).toBe(0);
  });

  it("discards a transfer it has already merged when the server replays it", async () => {
    const server = fakeServer(ownDirectory(laptop, phone));
    vi.stubGlobal("fetch", server.fetch);
    await send(laptop, await prepareHistory(memoryVault({ message: [incoming(uuid(70))] }), ACCOUNT));
    const stored = new Map(server.parts);
    const target = memoryVault();
    expect(await receiveHistory(target, ACCOUNT, withIdentity(phone), phone.keys))
      .toEqual({ messages: 1, contacts: 0, discarded: 0 });
    await target.remove("message", uuid(70));
    for (const [key, part] of stored) server.parts.set(key, part);
    expect(await receiveHistory(target, ACCOUNT, withIdentity(phone), phone.keys))
      .toEqual({ messages: 0, contacts: 0, discarded: 1 });
    expect(await target.get("message", uuid(70))).toBeUndefined();
  });

  it("imports only new contacts whose key and version match the live directory", async () => {
    const carol = "44444444-4444-4444-8444-444444444444";
    const server = fakeServer(ownDirectory(laptop, phone), {
      [PEER]: bobDirectory({ identityVersion: 2 }), // the copy pins an older key version
      [carol]: { accountId: carol, displayName: "Carol (new name)", handle: "carol", identityKey: "B".repeat(122),
        identityVersion: 3, devices: [] },
    });
    let limited = 1; // the first lookup hits the rate limit and is retried
    vi.stubGlobal("fetch", vi.fn((url, init) => (url.includes(carol) && limited-- > 0
      ? Promise.resolve(new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 }))
      : server.fetch(url, init))));
    const source = memoryVault({ contact: [
      contact({ identityVersion: 1 }),
      contact({ accountId: carol, displayName: "Carol", handle: "carol", identityKey: "B".repeat(122), identityVersion: 3 }),
      contact({ accountId: OTHER, handle: "gone" }), // no longer in the directory
      contact({ accountId: "55555555-5555-4555-8555-555555555555", handle: "huge", identityVersion: 2 ** 40 }),
    ] });
    await send(laptop, await prepareHistory(source, ACCOUNT));
    const target = memoryVault();
    expect(await receiveHistory(target, ACCOUNT, withIdentity(phone), phone.keys, async () => {}))
      .toEqual({ messages: 0, contacts: 1, discarded: 0 });
    expect(limited).toBe(-1);
    expect(await target.list("contact")).toEqual([{ accountId: carol, displayName: "Carol (new name)", handle: "carol",
      identityKey: "B".repeat(122), identityVersion: 3, verified: true }]);
  });

  it("discards a transfer that expands beyond the size cap", async () => {
    const server = fakeServer(ownDirectory(laptop, phone));
    vi.stubGlobal("fetch", server.fetch);
    const stream = new Blob([new Uint8Array(MAX_EXPANDED_BYTES + 1024)]).stream().pipeThrough(new CompressionStream("gzip"));
    const bomb = new Uint8Array(await new Response(stream).arrayBuffer());
    expect(bomb.length).toBeLessThan(PART_BYTES);
    const part = await sealHistoryPart({ account: ACCOUNT, sender: laptop.local.id, signingPrivateKey: laptop.keys.signing.privateKey,
      target: { id: phone.local.id, prekeyId: 1, prekey: phone.entry.prekey }, transfer: crypto.randomUUID(), index: 0, count: 1,
      bytes: bomb });
    server.parts.set(`${part.header.transfer}:0`, part);
    expect(await receiveHistory(memoryVault(), ACCOUNT, withIdentity(phone), phone.keys))
      .toEqual({ messages: 0, contacts: 0, discarded: 1 });
  });

  it("discards a transfer whose sender is not certified by this account's identity", async () => {
    const stranger = await makeDevice(await generateSigningKeyPair(true), uuid(3));
    const server = fakeServer(ownDirectory(laptop, phone, stranger));
    vi.stubGlobal("fetch", server.fetch);
    const prepared = await prepareHistory(memoryVault({ message: [incoming(uuid(50))] }), ACCOUNT);
    await send(stranger, prepared);
    const target = memoryVault();
    expect(await receiveHistory(target, ACCOUNT, withIdentity(phone), phone.keys))
      .toEqual({ messages: 0, contacts: 0, discarded: 1 });
    expect(await target.list("message")).toEqual([]);
    expect(server.parts.size).toBe(0);
  });

  it("refuses to send to a device that is not one of this account's verified devices", async () => {
    vi.stubGlobal("fetch", fakeServer(ownDirectory(laptop)).fetch);
    const prepared = await prepareHistory(memoryVault(), ACCOUNT);
    await expect(send(laptop, prepared)).rejects.toThrow("history_target_unavailable");
  });

  it("leaves an incomplete transfer on the server for a later sync", async () => {
    const server = fakeServer(ownDirectory(laptop, phone));
    vi.stubGlobal("fetch", server.fetch);
    const prepared = await prepareHistory(memoryVault({ message: Array.from({ length: 80 }, (_, i) =>
      incoming(uuid(2000 + i), { body: randomBody() })) }), ACCOUNT);
    await send(laptop, prepared);
    server.parts.delete([...server.parts.keys()][0]);
    const before = server.parts.size;
    expect(await receiveHistory(memoryVault(), ACCOUNT, withIdentity(phone), phone.keys))
      .toEqual({ messages: 0, contacts: 0, discarded: 0 });
    expect(server.parts.size).toBe(before);
  });

  it("retries transient upload failures", async () => {
    const server = fakeServer(ownDirectory(laptop, phone));
    let failures = 2;
    vi.stubGlobal("fetch", vi.fn((url, init) => (init?.method === "POST" && failures-- > 0
      ? Promise.resolve(new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 }))
      : server.fetch(url, init))));
    const waits = [];
    await send(laptop, await prepareHistory(memoryVault({ message: [incoming(uuid(60))] }), ACCOUNT),
      { wait: async ms => { waits.push(ms); } });
    expect(waits).toEqual([1000, 3000]);
    expect(server.parts.size).toBe(1);
  });

  it("does not retry when the target already has too many copies waiting", async () => {
    const busy = vi.fn(async () => new Response(JSON.stringify({ error: "history_target_busy" }), { status: 429 }));
    const server = fakeServer(ownDirectory(laptop, phone));
    vi.stubGlobal("fetch", vi.fn((url, init) => (init?.method === "POST" ? busy() : server.fetch(url, init))));
    const waits = [];
    await expect(send(laptop, await prepareHistory(memoryVault({ message: [incoming(uuid(61))] }), ACCOUNT),
      { wait: async ms => { waits.push(ms); } })).rejects.toThrow("history_target_busy");
    expect(busy).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });
});
