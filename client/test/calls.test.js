import { describe, expect, it } from "vitest";
import { cleanSignal } from "../src/lib/whispr/calls";
import { openEnvelope, openSignal, sealSignal, SIGNAL_MAX_AGE_MS } from "../src/lib/whispr/envelope";
import { exportSpki, generatePrekey, generateSigningKeyPair } from "../src/lib/whispr/keys";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const CALL = "33333333-3333-4333-8333-333333333333";

async function devices() {
  const signing = await generateSigningKeyPair();
  const prekey = await generatePrekey(1);
  return {
    sender: { account: ALICE, device: "44444444-4444-4444-8444-444444444444", signingPrivateKey: signing.privateKey },
    signingKey: await exportSpki(signing.publicKey),
    recipient: { account: BOB, device: "55555555-5555-4555-8555-555555555555", prekeyId: 1, prekey: prekey.prekey },
    prekeys: new Map([[1, prekey.keyPair]]),
  };
}
const open = (d, envelope, now) => openSignal({ envelope, self: { account: BOB, device: d.recipient.device },
  senderSigningKey: d.signingKey, prekeys: d.prekeys, now });

describe("call signal payloads", () => {
  it("keeps only the fields each kind needs", () => {
    expect(cleanSignal({ kind: "offer", sdp: "v=0\r\n", video: "yes", extra: 1 })).toEqual({ kind: "offer", sdp: "v=0\r\n", video: false });
    expect(cleanSignal({ kind: "answer", sdp: "v=0\r\n", video: true })).toEqual({ kind: "answer", sdp: "v=0\r\n" });
    expect(cleanSignal({ kind: "hangup", sdp: "v=0" })).toEqual({ kind: "hangup" });
  });

  it.each([
    ["an unknown kind", { kind: "ring" }], ["an offer without SDP", { kind: "offer" }],
    ["SDP that is not SDP", { kind: "answer", sdp: "<script>" }], ["oversized SDP", { kind: "offer", sdp: "v=0" + "a".repeat(15000) }],
    ["a non-object", "offer"],
  ])("rejects %s", (_, payload) => {
    expect(cleanSignal(payload)).toBeNull();
  });
});

describe("sealed call signals", () => {
  it("open only on the addressed device, from the signing device, while fresh", async () => {
    const d = await devices();
    const sentAt = Date.now();
    const envelope = await sealSignal({ sender: d.sender, recipient: d.recipient, call: CALL, sentAt,
      payload: { kind: "offer", sdp: "v=0\r\n", video: true } });
    expect((await open(d, envelope, sentAt)).payload).toEqual({ kind: "offer", sdp: "v=0\r\n", video: true });

    await expect(open(d, envelope, sentAt + SIGNAL_MAX_AGE_MS + 1)).rejects.toThrow("stale_signal");
    await expect(openSignal({ envelope, self: { account: BOB, device: d.sender.device }, senderSigningKey: d.signingKey,
      prekeys: d.prekeys })).rejects.toThrow("not_for_this_device");
    const other = await devices();
    await expect(openSignal({ envelope, self: { account: BOB, device: d.recipient.device }, senderSigningKey: other.signingKey,
      prekeys: d.prekeys })).rejects.toThrow("bad_signal_signature");
    const tampered = { ...envelope, header: { ...envelope.header, call: "66666666-6666-4666-8666-666666666666" } };
    await expect(open(d, tampered, sentAt)).rejects.toThrow("bad_signal_signature");
  });

  it("can never be accepted as a message", async () => {
    const d = await devices();
    const envelope = await sealSignal({ sender: d.sender, recipient: d.recipient, call: CALL, sentAt: Date.now(),
      payload: { kind: "hangup" } });
    await expect(openEnvelope({ envelope, self: { account: BOB, device: d.recipient.device }, senderSigningKey: d.signingKey,
      prekeys: d.prekeys })).rejects.toThrow("not_for_this_device");
  });
});
