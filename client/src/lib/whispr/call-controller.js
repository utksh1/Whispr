/**
 * One-to-one voice and video calls over WebRTC (Docs/SYSTEM_DESIGN.md §8.4). Audio and video are encrypted
 * end to end by DTLS-SRTP between the two browsers; the fingerprints that key it travel only in signed,
 * sealed signals (calls.js). ICE candidates are gathered before an offer or answer is sent (no trickle),
 * which keeps signalling to one message each way.
 *
 * The controller holds at most one call. It reports state through `onChange(snapshot)`:
 * { id, peer, video, direction: "outgoing" | "incoming", phase, reason?, connectedAt?, localStream?,
 *   remoteStream?, muted, cameraOff }, phase being "starting", "ringing", "connecting", "connected" or "ended".
 *
 * Every step that awaits re-checks that its call is still live: anything a finished call created after the
 * user hung up (microphone, camera, connection) is stopped at once, and nothing more is sent for it.
 */
import { fetchSignals, iceServers, sendSignal } from "./calls.js";

const RING_TIMEOUT_MS = 45_000;
const GATHER_TIMEOUT_MS = 3_000;
const RECONNECT_GRACE_MS = 10_000;
const ENDED_VISIBLE_MS = 4_000;
/** Socket hints carry signals as they arrive; polling is only the fallback during a call. */
const POLL_MS = 5_000;
/** At most one automatic "busy" reply per caller in this window, so a flood of offers is not amplified. */
const BUSY_REPLY_MS = 30_000;

/** Waits until ICE gathering finishes, or a few seconds: candidates found by then go in the SDP. */
function gathered(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => { if (pc.iceGatheringState === "complete") finish(); };
    const timer = setTimeout(finish, GATHER_TIMEOUT_MS);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

const failure = error => (error?.name === "NotAllowedError" ? "media_denied"
  : error?.name === "NotFoundError" ? "no_device"
    : ["identity_changed", "identity_mismatch"].includes(error?.message) ? "identity_changed" : "failed");

const stopStream = stream => stream?.getTracks().forEach(track => track.stop());

/**
 * `withLock(task)` runs vault-writing work under the account lock; `getKeys()` returns the current device
 * keys (prekeys rotate); `onIncoming(snapshot)` fires when a call starts ringing here.
 */
export function createCallController({ vault, account, local, getKeys, withLock, onChange, onIncoming, now = Date.now }) {
  let call = null;
  const finished = new Set();
  const busyReplies = new Map();
  let polling = null;
  let pollTimer = null;

  const signal = async (peer, id, payload, options = {}) =>
    withLock(async () => sendSignal({ vault, account, local, keys: await getKeys(), peer, call: id, payload, ...options }));
  const quietly = promise => promise.catch(() => {});
  const live = id => call?.id === id && call.phase !== "ended";

  function publish() {
    const snapshot = call && { id: call.id, peer: call.peer, video: call.video, direction: call.direction, phase: call.phase,
      reason: call.reason, connectedAt: call.connectedAt, localStream: call.localStream, remoteStream: call.remoteStream,
      muted: call.muted, cameraOff: call.cameraOff };
    onChange(snapshot);
    const active = call && call.phase !== "ended";
    if (active && !pollTimer) pollTimer = setInterval(() => { quietly(poll()); }, POLL_MS);
    if (!active && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    return snapshot;
  }

  /** Changes a live call. An ended call can never be changed again (only finish() ends a call). */
  function update(id, patch) {
    if (!live(id)) return;
    call = { ...call, ...patch };
    publish();
  }

  /** Ends the call here: stops media, closes the connection and shows the outcome briefly. */
  function finish(id, reason) {
    if (!live(id)) return;
    clearTimeout(call.ringTimer);
    clearTimeout(call.lostTimer);
    call.pc?.close();
    stopStream(call.localStream);
    finished.add(id);
    call = { ...call, phase: "ended", reason, pc: null, localStream: null, remoteStream: null };
    publish();
    setTimeout(() => {
      if (call?.id === id && call.phase === "ended") {
        call = null;
        publish();
      }
    }, ENDED_VISIBLE_MS);
  }

  function createPeer(id, config, stream) {
    const pc = new RTCPeerConnection({ iceServers: config.iceServers ?? [] });
    for (const track of stream.getTracks()) pc.addTrack(track, stream);
    const remote = new MediaStream();
    pc.addEventListener("track", event => {
      remote.addTrack(event.track);
      update(id, { remoteStream: remote });
    });
    pc.addEventListener("connectionstatechange", () => {
      if (!live(id)) return;
      clearTimeout(call.lostTimer);
      if (pc.connectionState === "connected") {
        update(id, { phase: "connected", connectedAt: call.connectedAt ?? now() });
      } else if (pc.connectionState === "failed") {
        quietly(hangupSignal(call));
        finish(id, "connection_failed");
      } else if (pc.connectionState === "disconnected") {
        call.lostTimer = setTimeout(() => {
          if (live(id) && pc.connectionState !== "connected") finish(id, "connection_lost");
        }, RECONNECT_GRACE_MS);
      }
    });
    return pc;
  }

  const media = video => navigator.mediaDevices.getUserMedia({ audio: true,
    video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false });

  /** Tells the other side the call is over: the answering device, or every ringing device before an answer. */
  function hangupSignal(current) {
    if (current.direction === "incoming") return signal(current.peer, current.id, { kind: "hangup" }, { only: [current.from] });
    if (current.answeredBy) return signal(current.peer, current.id, { kind: "hangup" }, { only: [current.answeredBy] });
    return current.targets?.length ? signal(current.peer, current.id, { kind: "cancel" }, { only: current.targets }) : Promise.resolve();
  }

  async function start(peer, { video = false } = {}) {
    if (call && call.phase !== "ended") throw new Error("call_in_progress");
    const id = crypto.randomUUID();
    call = { id, peer, video, direction: "outgoing", phase: "starting", muted: false, cameraOff: false };
    publish();
    let stream;
    let pc;
    let targets = [];
    const abandon = () => {
      stopStream(stream);
      pc?.close();
    };
    try {
      stream = await media(video);
      if (!live(id)) return abandon();
      update(id, { localStream: stream });
      const config = await iceServers();
      if (!live(id)) return abandon();
      pc = createPeer(id, config, stream);
      update(id, { pc });
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (!live(id)) return abandon();
      const reached = await signal(peer, id, { kind: "offer", sdp: pc.localDescription.sdp, video }, {
        onTargets: devices => { targets = devices; update(id, { targets: devices }); },
      });
      if (!live(id)) {
        // Hung up while the offer was in flight: make sure every device it reached stops ringing.
        if (reached.length) quietly(signal(peer, id, { kind: "cancel" }, { only: reached }));
        return abandon();
      }
      if (!reached.length) return finish(id, "unavailable");
      update(id, { phase: "ringing", targets: reached, ringTimer: setTimeout(() => {
        if (!live(id) || call.answeredBy) return;
        quietly(hangupSignal(call));
        finish(id, "no_answer");
      }, RING_TIMEOUT_MS) });
    } catch (error) {
      if (live(id)) {
        if (targets.length) quietly(signal(peer, id, { kind: "cancel" }, { only: targets }));
        finish(id, failure(error));
      }
      abandon();
    }
  }

  /** Answers the ringing call; `audioOnly` answers a video call without turning the camera on. */
  async function accept({ audioOnly = false } = {}) {
    if (call?.direction !== "incoming" || call.phase !== "ringing") return;
    const { id, peer, from, remoteOffer } = call;
    const video = call.video && !audioOnly;
    clearTimeout(call.ringTimer);
    update(id, { phase: "connecting" });
    let stream;
    let pc;
    const abandon = () => {
      stopStream(stream);
      pc?.close();
    };
    try {
      stream = await media(video);
      if (!live(id)) return abandon();
      update(id, { localStream: stream });
      const config = await iceServers();
      if (!live(id)) return abandon();
      pc = createPeer(id, config, stream);
      update(id, { pc });
      await pc.setRemoteDescription({ type: "offer", sdp: remoteOffer });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (!live(id)) return abandon();
      await signal(peer, id, { kind: "answer", sdp: pc.localDescription.sdp }, { only: [from] });
      if (!live(id)) {
        // Hung up while the answer was in flight: end it on the caller's side too.
        quietly(signal(peer, id, { kind: "hangup" }, { only: [from] }));
        return abandon();
      }
      // Stop this account's other devices ringing; harmless if there are none.
      quietly(signal(peer, id, { kind: "handled" }, { to: "own" }));
    } catch (error) {
      if (live(id)) {
        quietly(signal(peer, id, { kind: "decline" }, { only: [from] }));
        finish(id, failure(error));
      }
      abandon();
    }
  }

  function decline() {
    if (call?.direction !== "incoming" || call.phase !== "ringing") return;
    const { id, peer, from } = call;
    quietly(signal(peer, id, { kind: "decline" }, { only: [from] }));
    quietly(signal(peer, id, { kind: "handled" }, { to: "own" }));
    finish(id, "declined_here");
  }

  function hangup() {
    if (!call || call.phase === "ended") return;
    if (call.direction === "incoming" && call.phase === "ringing") return decline();
    quietly(hangupSignal(call));
    finish(call.id, "ended");
  }

  function setTrack(kind, field) {
    if (!call?.localStream || call.phase === "ended") return;
    const off = !call[field];
    for (const track of call.localStream.getTracks()) if (track.kind === kind) track.enabled = !off;
    update(call.id, { [field]: off });
  }

  async function handleAnswer({ from, payload }) {
    const { id, peer, targets, pc } = call;
    clearTimeout(call.ringTimer);
    update(id, { answeredBy: from.device, phase: "connecting" });
    const others = targets.filter(device => device !== from.device);
    if (others.length) quietly(signal(peer, id, { kind: "cancel" }, { only: others }));
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
    } catch {
      quietly(signal(peer, id, { kind: "hangup" }, { only: [from.device] }));
      finish(id, "failed");
    }
  }

  /** An offer starts ringing here, unless a call is already in progress (then: at most one "busy" reply). */
  function ring({ call: id, sentAt, from, payload }) {
    const left = RING_TIMEOUT_MS - Math.max(0, now() - sentAt);
    if (left <= 0) return;
    if (call && call.phase !== "ended") {
      const last = busyReplies.get(from.account) ?? 0;
      if (now() - last < BUSY_REPLY_MS) return;
      busyReplies.set(from.account, now());
      quietly(signal(from.account, id, { kind: "busy" }, { only: [from.device] }));
      return;
    }
    call = { id, peer: from.account, video: payload.video, direction: "incoming", phase: "ringing", from: from.device,
      remoteOffer: payload.sdp, muted: false, cameraOff: false, ringTimer: setTimeout(() => finish(id, "missed"), left) };
    const snapshot = publish();
    onIncoming?.(snapshot);
  }

  /** Applies verified signals. Offers start ringing; everything else must belong to the current call. */
  async function handle(signals) {
    for (const item of signals) {
      const { call: id, from, own, payload } = item;
      if (finished.has(id)) continue;
      if (payload.kind === "offer") {
        if (!own && call?.id !== id) ring(item);
        continue;
      }
      if (!live(id)) continue;
      const fromPeer = !own && from.account === call.peer;
      if (call.direction === "outgoing") {
        // Before an answer, only devices this call rang may answer, decline or report busy.
        const rang = fromPeer && !call.answeredBy && (call.targets ?? []).includes(from.device);
        if (payload.kind === "answer" && rang) await handleAnswer(item);
        else if (["decline", "busy", "hangup"].includes(payload.kind) && rang) {
          const others = call.targets.filter(device => device !== from.device);
          if (others.length) quietly(signal(call.peer, id, { kind: "cancel" }, { only: others }));
          finish(id, payload.kind === "busy" ? "busy" : "declined");
        } else if (payload.kind === "hangup" && fromPeer && from.device === call.answeredBy) finish(id, "ended");
      } else {
        const fromCaller = fromPeer && from.device === call.from;
        if (payload.kind === "cancel" && fromCaller && (call.phase === "ringing" || call.phase === "connecting")) {
          finish(id, call.phase === "ringing" ? "missed" : "ended");
        } else if (payload.kind === "hangup" && fromCaller) finish(id, "ended");
        else if (payload.kind === "handled" && own && call.phase === "ringing") finish(id, "answered_elsewhere");
      }
    }
  }

  /** Fetches and applies waiting signals; overlapping calls share one fetch. */
  function poll() {
    polling ??= (async () => {
      try {
        const signals = await withLock(async () => fetchSignals(vault, account, local, await getKeys()));
        await handle(signals);
      } finally {
        polling = null;
      }
    })();
    return polling;
  }

  return {
    start, accept, decline, hangup, poll,
    /** Applies signals already verified by fetchSignals (poll does both). */
    receive: handle,
    toggleMute: () => setTrack("audio", "muted"),
    toggleCamera: () => setTrack("video", "cameraOff"),
    dispose() {
      if (call && call.phase !== "ended") {
        if (call.direction === "incoming" && call.phase === "ringing") decline();
        else {
          quietly(hangupSignal(call));
          finish(call.id, "ended");
        }
      }
      clearInterval(pollTimer);
      pollTimer = null;
    },
  };
}
