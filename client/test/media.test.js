import { afterEach, describe, expect, it, vi } from "vitest";
import { openEnvelope, sealEnvelope } from "../src/lib/whispr/envelope";
import { cleanSnapshot, SNAPSHOT_FORMAT } from "../src/lib/whispr/history-snapshot";
import { exportSpki, generatePrekey, generateSigningKeyPair, nowSeconds } from "../src/lib/whispr/keys";
import {
  cleanAttachment, cleanName, loadAttachment, MAX_MEDIA_BYTES, mediaBlob, mediaKind, prepareMedia, saveName, uploadAttachment,
} from "../src/lib/whispr/media";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const PEER = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const KEY = "k".repeat(43);
const valid = extra => ({ id: ID, key: KEY, type: "image/webp", name: "cat.webp", size: 1234, width: 640, height: 480,
  thumb: "AbC-_9", ...extra });

/** An in-memory vault with the openVault() interface media.js uses. */
function byteVault() {
  const rows = new Map();
  return {
    rows,
    async getBytes(type, id) { return rows.get(`${type}:${id}`)?.slice(); },
    async putBytes(type, id, bytes) { rows.set(`${type}:${id}`, bytes.slice()); },
    async put(type, id, value) { rows.set(`${type}:${id}`, structuredClone(value)); },
    async list(type) { return [...rows].filter(([key]) => key.startsWith(type + ":")).map(([, value]) => value); },
    async remove(type, id) { rows.delete(`${type}:${id}`); },
  };
}

/** Object storage and the /v1/media API, in memory. */
function fakeMediaServer() {
  const objects = new Map();
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  let next = 0;
  return {
    objects,
    fetch: vi.fn(async (url, init = {}) => {
      const { pathname, origin } = new URL(url);
      if (origin === "https://media.test") {
        const id = pathname.split("/").pop();
        if (init.method === "PUT") {
          if (init.headers?.["Content-Type"] !== "application/octet-stream") return new Response(null, { status: 403 });
          objects.set(id, new Uint8Array(await new Response(init.body).arrayBuffer()));
          return new Response(null, { status: 200 });
        }
        return objects.has(id) ? new Response(objects.get(id)) : new Response(null, { status: 404 });
      }
      if (pathname === "/v1/media" && init.method === "POST") {
        const id = `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
        return json({ id, upload: { method: "PUT", url: `https://media.test/bucket/media/${id}?sig=x`,
          headers: { "Content-Type": "application/octet-stream" } } }, 201);
      }
      const complete = pathname.match(/^\/v1\/media\/([0-9a-f-]{36})\/complete$/);
      if (complete) return json({ id: complete[1] });
      const download = pathname.match(/^\/v1\/media\/([0-9a-f-]{36})$/);
      if (download) {
        return objects.has(download[1]) ? json({ url: `https://media.test/bucket/media/${download[1]}?sig=y` })
          : json({ error: "media_not_found" }, 404);
      }
      return json({ error: "not_found" }, 404);
    }),
  };
}

describe("attachment descriptors", () => {
  it("keeps only known, well-formed fields", () => {
    expect(cleanAttachment({ ...valid(), extra: "dropped" })).toEqual(valid());
    expect(cleanAttachment(valid({ width: undefined, height: undefined, thumb: undefined })))
      .toEqual({ id: ID, key: KEY, type: "image/webp", name: "cat.webp", size: 1234 });
  });

  it.each([
    ["a non-UUID id", { id: "x" }], ["a short key", { key: "k" }], ["a bad type", { type: "text/html; x" }],
    ["a path in the name", { name: "../../etc/passwd" }], ["a bidi override in the name", { name: "photo\u202egpj.exe" }],
    ["an empty file", { size: 0 }], ["an oversized file", { size: MAX_MEDIA_BYTES + 1 }],
    ["a bad width", { width: 0 }], ["a non-base64url thumbnail", { thumb: "a+b" }],
  ])("rejects %s", (_, extra) => {
    expect(cleanAttachment(valid(extra))).toBeNull();
  });

  it("cleans file names of paths, control and bidi characters", () => {
    expect(cleanName("C:\\Users\\me\\holiday.jpg")).toBe("holiday.jpg");
    expect(cleanName("a\u0000b\u202ec.txt")).toBe("abc.txt");
    expect(cleanName("")).toBe("file");
  });

  it("saves inline types under their real extension, whatever name the sender chose", () => {
    expect(saveName(valid({ type: "image/png", name: "invoice.exe" }))).toBe("invoice.png");
    expect(saveName(valid({ type: "video/mp4", name: "clip" }))).toBe("clip.mp4");
    expect(saveName(valid({ type: "application/pdf", name: "report.pdf" }))).toBe("report.pdf");
  });

  it("flags photos and videos it cannot clean, so the sender is asked first", async () => {
    const file = (name, type) => new File([new Uint8Array([1, 2, 3])], name, { type });
    expect((await prepareMedia(file("IMG_1.HEIC", "image/heic"))).keepsMetadata).toBe(true);
    expect((await prepareMedia(file("clip.mov", "video/quicktime"))).keepsMetadata).toBe(true);
    expect((await prepareMedia(file("photo.jpg", ""))).keepsMetadata).toBe(true);
    expect((await prepareMedia(file("party.gif", "image/gif"))).keepsMetadata).toBe(false);
    expect((await prepareMedia(file("notes.pdf", "application/pdf"))).keepsMetadata).toBe(false);
  });

  it("shows only known media types inline and serves everything else as opaque bytes", () => {
    expect(mediaKind("image/png")).toBe("image");
    expect(mediaKind("video/mp4")).toBe("video");
    for (const type of ["image/svg+xml", "text/html", "application/pdf"]) {
      expect(mediaKind(type)).toBe("file");
      expect(mediaBlob({ type }, new Uint8Array(1)).type).toBe("application/octet-stream");
    }
  });
});

describe("upload and download", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("encrypts before upload, caches its own copy, and decrypts on another device", async () => {
    const server = fakeMediaServer();
    vi.stubGlobal("fetch", server.fetch);
    const bytes = new TextEncoder().encode("a very private photo ".repeat(50));
    const sender = byteVault();
    const attachment = await uploadAttachment(sender, { bytes, type: "image/png", name: "p.png", width: 10, height: 10 });
    expect(attachment).toMatchObject({ type: "image/png", name: "p.png", size: bytes.length });
    const stored = server.objects.get(attachment.id);
    expect(stored.length).toBe(bytes.length + 28);
    expect(new TextDecoder().decode(stored)).not.toContain("private");
    expect(await sender.getBytes("media", attachment.id)).toEqual(bytes);

    const receiver = byteVault();
    const blob = await loadAttachment(receiver, attachment);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    expect(blob.type).toBe("image/png");
    server.objects.clear();
    expect(new Uint8Array(await (await loadAttachment(receiver, attachment)).arrayBuffer())).toEqual(bytes);
  });

  it("refuses tampered ciphertext, a wrong key, and reports media the server no longer has", async () => {
    const server = fakeMediaServer();
    vi.stubGlobal("fetch", server.fetch);
    const attachment = await uploadAttachment(byteVault(), { bytes: new Uint8Array([1, 2, 3, 4]), type: "application/pdf", name: "a.pdf" });
    const original = server.objects.get(attachment.id);
    server.objects.set(attachment.id, original.map((b, i) => (i === 20 ? b ^ 1 : b)));
    await expect(loadAttachment(byteVault(), attachment)).rejects.toThrow("media_corrupt");
    server.objects.set(attachment.id, original);
    await expect(loadAttachment(byteVault(), { ...attachment, key: "A".repeat(43) })).rejects.toThrow("media_corrupt");
    server.objects.delete(attachment.id);
    await expect(loadAttachment(byteVault(), attachment)).rejects.toThrow("media_expired");
  });

  it("downloads at most three files at a time and refuses a wrong-size body before reading it", async () => {
    const server = fakeMediaServer();
    vi.stubGlobal("fetch", server.fetch);
    const attachments = [];
    for (let i = 0; i < 6; i += 1) {
      attachments.push(await uploadAttachment(byteVault(), { bytes: new Uint8Array([i, 1, 2]), type: "application/pdf", name: "a.pdf" }));
    }
    let active = 0;
    let peak = 0;
    const release = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      if (!new URL(url).origin.startsWith("https://media.test")) return server.fetch(url, init);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => release.push(resolve));
      active -= 1;
      return server.fetch(url, init);
    }));
    let settled = false;
    const loads = Promise.all(attachments.map(attachment => loadAttachment(byteVault(), attachment)))
      .finally(() => { settled = true; });
    while (!settled) {
      await new Promise(resolve => setTimeout(resolve, 5));
      release.splice(0).forEach(resolve => resolve());
    }
    await loads;
    expect(peak).toBe(3);

    vi.stubGlobal("fetch", vi.fn(async (url, init) => (new URL(url).origin === "https://media.test"
      ? new Response(new Uint8Array(10), { headers: { "content-length": "999999999" } }) : server.fetch(url, init))));
    await expect(loadAttachment(byteVault(), attachments[0])).rejects.toThrow("media_corrupt");
  });

  it("refuses files over the size limit before contacting the server", async () => {
    const server = fakeMediaServer();
    vi.stubGlobal("fetch", server.fetch);
    await expect(uploadAttachment(byteVault(), { bytes: new Uint8Array(MAX_MEDIA_BYTES + 1), type: "video/mp4", name: "v.mp4" }))
      .rejects.toThrow("media_too_large");
    expect(server.fetch).not.toHaveBeenCalled();
  });
});

describe("media messages", () => {
  async function pairOfDevices() {
    const signing = await generateSigningKeyPair();
    const prekey = await generatePrekey(1);
    return {
      sender: { account: PEER, device: "44444444-4444-4444-8444-444444444444", signingPrivateKey: signing.privateKey },
      signingKey: await exportSpki(signing.publicKey),
      recipient: { account: ACCOUNT, device: "55555555-5555-4555-8555-555555555555", prekeyId: 1, prekey: prekey.prekey },
      prekeys: new Map([[1, prekey.keyPair]]),
    };
  }
  const seal = (d, payload) => sealEnvelope({ sender: d.sender, recipient: d.recipient, peerAccount: ACCOUNT,
    messageId: crypto.randomUUID(), sentAt: 100, payload: { v: 1, sentAt: 100, ...payload } });
  const open = (d, envelope) => openEnvelope({ envelope, self: { account: ACCOUNT, device: d.recipient.device },
    senderSigningKey: d.signingKey, prekeys: d.prekeys });

  it("carry a validated attachment end to end, and malformed ones are refused", async () => {
    const d = await pairOfDevices();
    const { payload } = await open(d, await seal(d, { kind: "media", body: "", attachment: { ...valid(), extra: 1 } }));
    expect(payload.attachment).toEqual(valid());
    await expect(open(d, await seal(d, { kind: "media", body: "", attachment: valid({ name: "../x" }) })))
      .rejects.toThrow("bad_attachment");
    await expect(open(d, await seal(d, { kind: "text", body: "hi", attachment: valid() }))).rejects.toThrow("bad_payload");
    await expect(open(d, await seal(d, { kind: "media", body: "no file" }))).rejects.toThrow("bad_payload");
  });

  it("keep their attachment in history copies; a malformed one drops the message", () => {
    const message = { id: ID, peer: PEER, body: "", sentAt: 100, direction: "in", sender: PEER,
      sourceDevice: "44444444-4444-4444-8444-444444444444", status: "received" };
    const snapshot = cleanSnapshot({ format: SNAPSHOT_FORMAT, account: ACCOUNT, contacts: [], reads: [], tombstones: [],
      archives: [], exportedAt: nowSeconds(), messages: [
        { ...message, attachment: valid() },
        { ...message, id: "66666666-6666-4666-8666-666666666666", attachment: valid({ size: -1 }) },
      ] }, ACCOUNT);
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0].attachment).toEqual(valid());
  });
});
