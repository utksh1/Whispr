import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent = [];
let beforePost = null;
vi.mock("../src/lib/whispr/calls.js", () => ({
  iceServers: async () => ({ iceServers: [] }),
  fetchSignals: async () => [],
  sendSignal: async ({ call, payload, only, onTargets }) => {
    const targets = only ?? ["peer-device-1", "peer-device-2"];
    onTargets?.(targets);
    if (beforePost) await beforePost();
    sent.push({ call, kind: payload.kind, only });
    return targets;
  },
}));
const { createCallController } = await import("../src/lib/whispr/call-controller.js");

const PEER = "22222222-2222-4222-8222-222222222222";
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** getUserMedia that resolves when the test says so, with tracks that record being stopped. */
function deferredMedia() {
  const tracks = [{ kind: "audio", enabled: true, stopped: false, stop() { this.stopped = true; } }];
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  return { tracks, grant: () => resolve({ getTracks: () => tracks }), getUserMedia: () => pending };
}

class FakePeer {
  constructor() {
    this.iceGatheringState = "complete";
    this.connectionState = "new";
    this.closed = false;
    FakePeer.created.push(this);
  }
  addTrack() {}
  addEventListener() {}
  async createOffer() { return { type: "offer", sdp: "v=0 offer" }; }
  async createAnswer() { return { type: "answer", sdp: "v=0 answer" }; }
  async setLocalDescription(description) { this.localDescription = description; }
  async setRemoteDescription(description) { this.remoteDescription = description; }
  close() { this.closed = true; }
}

function controller() {
  const states = [];
  const instance = createCallController({ vault: {}, account: "me", local: { id: "my-device" }, getKeys: async () => ({}),
    withLock: task => task(), onChange: snapshot => states.push(snapshot) });
  return { instance, states, last: () => states.at(-1) };
}
const offer = (extra = {}) => ({ call: "call-1", sentAt: Date.now(), own: false,
  from: { account: PEER, device: "peer-device-1" }, payload: { kind: "offer", sdp: "v=0 remote", video: false }, ...extra });

describe("call controller", () => {
  let media;
  beforeEach(() => {
    sent.length = 0;
    beforePost = null;
    FakePeer.created = [];
    media = deferredMedia();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: media.getUserMedia } });
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    vi.stubGlobal("MediaStream", class { addTrack() {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hanging up while the microphone prompt is open never sends an offer and stops the late tracks", async () => {
    const { instance, last } = controller();
    const starting = instance.start(PEER, { video: false });
    instance.hangup();
    media.grant();
    await starting;
    expect(sent.map(item => item.kind)).not.toContain("offer");
    expect(media.tracks[0].stopped).toBe(true);
    expect(FakePeer.created).toHaveLength(0);
    expect(last()).toMatchObject({ phase: "ended", reason: "ended" });
  });

  it("a busy reply that arrives before the offer request returns still ends the call", async () => {
    const { instance, last } = controller();
    media.grant();
    let releasePost;
    beforePost = () => new Promise(resolve => { releasePost = resolve; });
    const starting = instance.start(PEER, { video: false });
    await vi.waitFor(() => expect(releasePost).toBeTypeOf("function"));
    beforePost = null;
    await instance.receive([{ call: last().id, sentAt: Date.now(), own: false, from: { account: PEER, device: "peer-device-2" },
      payload: { kind: "busy" } }]);
    expect(last()).toMatchObject({ phase: "ended", reason: "busy" });
    releasePost();
    await starting;
    expect(last()).toMatchObject({ phase: "ended", reason: "busy" });
    expect(FakePeer.created[0].closed).toBe(true);
    expect(media.tracks[0].stopped).toBe(true);
  });

  it("accept then hang up before the microphone is ready: no answer, a hang-up, tracks stopped", async () => {
    const { instance, last } = controller();
    await instance.receive([offer()]);
    const accepting = instance.accept();
    instance.hangup();
    media.grant();
    await accepting;
    await flush();
    expect(sent.map(item => item.kind)).not.toContain("answer");
    expect(sent.map(item => item.kind)).toContain("hangup");
    expect(media.tracks[0].stopped).toBe(true);
    expect(last()).toMatchObject({ phase: "ended" });
  });

  it("honours the caller's cancel while this side is still connecting", async () => {
    const { instance, last } = controller();
    await instance.receive([offer()]);
    const accepting = instance.accept();
    await instance.receive([offer({ payload: { kind: "cancel" } })]);
    expect(last()).toMatchObject({ phase: "ended" });
    media.grant();
    await accepting;
    expect(sent.map(item => item.kind)).not.toContain("answer");
    expect(media.tracks[0].stopped).toBe(true);
  });

  it("ignores a decline from a device the call never rang, and stale offers", async () => {
    const { instance, last } = controller();
    media.grant();
    await instance.start(PEER, { video: false });
    expect(last().phase).toBe("ringing");
    await instance.receive([{ call: last().id, sentAt: Date.now(), own: false, from: { account: PEER, device: "not-rung" },
      payload: { kind: "decline" } }]);
    expect(last().phase).toBe("ringing");
    instance.hangup();

    const other = controller();
    await other.instance.receive([offer({ call: "old", sentAt: Date.now() - 60_000 })]);
    expect(other.states).toEqual([]);
  });

  it("replies busy to a second caller at most once per window", async () => {
    const { instance } = controller();
    await instance.receive([offer()]);
    const intruder = { account: "33333333-3333-4333-8333-333333333333", device: "d" };
    for (let i = 0; i < 5; i += 1) {
      await instance.receive([offer({ call: `spam-${i}`, from: intruder })]);
    }
    await flush();
    expect(sent.filter(item => item.kind === "busy")).toHaveLength(1);
  });
});
