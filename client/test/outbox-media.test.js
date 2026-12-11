import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/whispr/api", () => ({ apiRequest: vi.fn() }));
vi.mock("../src/lib/whispr/media", () => ({ uploadAttachment: vi.fn(), forgetMedia: vi.fn() }));
vi.mock("../src/lib/whispr/keys", async importOriginal => ({
  ...await importOriginal(), importVerifyKey: vi.fn(async () => ({})),
}));

import { apiRequest } from "../src/lib/whispr/api";
import { uploadAttachment } from "../src/lib/whispr/media";
import { queueMessage, syncOutbox } from "../src/lib/whispr/messenger";

const account = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const local = { id: "44444444-4444-4444-8444-444444444444", identityKey: "self" };
const pin = { accountId: peer, identityKey: "key", identityVersion: 1 };
const attachment = { id: "55555555-5555-4555-8555-555555555555", key: "key", name: "file.pdf", type: "application/pdf", size: 3 };

function vault() {
  const rows = new Map([[`contact:${peer}`, pin]]);
  return {
    async get(type, key) { return rows.get(`${type}:${key}`); },
    async put(type, key, value) { rows.set(`${type}:${key}`, structuredClone(value)); },
    async getBytes(type, key) { return rows.get(`${type}:${key}`); },
    async putBytes(type, key, value) { rows.set(`${type}:${key}`, value.slice()); },
    async putOutboxMessage(message, bytes) {
      rows.set(`message:${message.id}`, structuredClone(message));
      if (bytes) rows.set(`outbox-media:${message.id}`, bytes.slice());
      else rows.delete(`outbox-media:${message.id}`);
    },
    async remove(type, key) { rows.delete(`${type}:${key}`); },
    async list(type) { return [...rows].filter(([key]) => key.startsWith(type + ":")).map(([, value]) => value); },
  };
}

describe("attachment outbox", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    apiRequest.mockImplementation(async path => {
      if (path === `/v1/accounts/${peer}/keys`) return { ...pin, devices: [] };
      throw new TypeError("offline");
    });
  });

  it("retains a file after an offline upload and saves its descriptor before sending", async () => {
    const storage = vault();
    await queueMessage(storage, local, peer, "hello", pin, undefined,
      { id, pendingMedia: { name: "file.pdf", type: "application/pdf" }, bytes: new Uint8Array([1, 2, 3]) });
    uploadAttachment.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(attachment);
    await expect(syncOutbox(storage, account, local, {})).rejects.toThrow("offline");
    expect(await storage.getBytes("outbox-media", id)).toEqual(new Uint8Array([1, 2, 3]));
    expect(await storage.get("message", id)).toMatchObject({ status: "queued", pendingMedia: { name: "file.pdf" } });
    await expect(syncOutbox(storage, account, local, {})).rejects.toThrow("offline");
    expect(await storage.get("message", id)).toMatchObject({ status: "queued", attachment });
    expect((await storage.get("message", id)).pendingMedia).toBeUndefined();
    expect(await storage.getBytes("outbox-media", id)).toBeUndefined();
  });

  it("does not upload when the contact identity changes", async () => {
    const storage = vault();
    await queueMessage(storage, local, peer, "", pin, undefined,
      { id, pendingMedia: { name: "file.pdf" }, bytes: new Uint8Array([1]) });
    apiRequest.mockResolvedValue({ ...pin, identityKey: "changed", identityVersion: 2, devices: [] });
    await syncOutbox(storage, account, local, {});
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(await storage.get("message", id)).toMatchObject({ status: "failed", failure: "identity_changed" });
    expect(await storage.getBytes("outbox-media", id)).toEqual(new Uint8Array([1]));
  });

  it("keeps the uploaded descriptor when sending fails permanently", async () => {
    const storage = vault();
    await queueMessage(storage, local, peer, "", pin, undefined,
      { id, pendingMedia: { name: "file.pdf" }, bytes: new Uint8Array([1]) });
    uploadAttachment.mockResolvedValue(attachment);
    apiRequest.mockImplementation(async path => path === `/v1/accounts/${peer}/keys`
      ? { ...pin, devices: [] } : { accountId: account, identityKey: local.identityKey, devices: [] });
    await syncOutbox(storage, account, local, {});
    expect(await storage.get("message", id)).toMatchObject({ status: "failed", failure: "no_recipient_device", attachment });
    expect((await storage.get("message", id)).pendingMedia).toBeUndefined();
    expect(await storage.getBytes("outbox-media", id)).toBeUndefined();
  });
});
