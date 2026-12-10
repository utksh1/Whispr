"use client";

import { useCallback, useEffect, useState } from "react";
import { Avatar } from "./Avatar";

const OUTCOMES = {
  ended: "Call ended",
  no_answer: "No answer",
  declined: "Call declined",
  declined_here: "Call declined",
  busy: "Busy on another call",
  missed: "Missed call",
  answered_elsewhere: "Answered on another device",
  unavailable: "No device of theirs can take calls right now.",
  media_denied: "Allow microphone (and camera) access in your browser to call.",
  no_device: "No microphone or camera was found.",
  identity_changed: "This contact’s identity changed. Check their safety number before calling.",
  connection_failed: "Could not connect. This network may need a relay (TURN) server.",
  connection_lost: "Connection lost",
  failed: "The call could not be set up.",
};

/**
 * A callback ref that attaches a MediaStream to a <video> or <audio> element. Being a callback, it also runs
 * when the element first mounts (e.g. the remote video appears only once the call connects).
 */
function useStream(stream) {
  return useCallback(node => {
    if (node && node.srcObject !== (stream ?? null)) node.srcObject = stream ?? null;
  }, [stream]);
}

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return <time className="call-elapsed" aria-label={`Call time ${text}`}>{text}</time>;
}

function statusText(call, name) {
  if (call.phase === "ended") return OUTCOMES[call.reason] ?? OUTCOMES.ended;
  if (call.direction === "incoming" && call.phase === "ringing") return `${name} is calling`;
  if (call.phase === "starting") return "Starting…";
  if (call.phase === "ringing") return `Calling ${name}…`;
  if (call.phase === "connecting") return "Connecting…";
  return call.video ? "Video call" : "Voice call";
}

/** Accept and Decline ignore input this long after a ring appears, so a tap meant for something else cannot answer. */
const ARM_DELAY_MS = 700;
const TRUST = {
  verified: "Verified contact",
  unverified: "Not verified",
  unknown: "Not in your conversations — check who this is before answering",
};

const hasVideo = stream => !!stream?.getVideoTracks().length;

/**
 * The call surface: a ringing prompt for incoming calls (with the caller's handle and whether you have
 * verified them), then remote video (or the avatar for voice calls) with a local preview and controls.
 * Remote audio always plays through an <audio> element. `trust` is "verified", "unverified" or "unknown".
 */
export function CallPanel({ call, peerName, peerHandle, trust, onAccept, onDecline, onHangup, onToggleMute, onToggleCamera }) {
  const ringing = call.direction === "incoming" && call.phase === "ringing";
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!ringing) return undefined;
    const timer = setTimeout(() => setArmed(true), ARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ringing]);
  const remoteHasVideo = hasVideo(call.remoteStream);
  const localHasVideo = hasVideo(call.localStream);
  const showVideo = remoteHasVideo && call.phase === "connected";
  const remoteVideo = useStream(showVideo ? call.remoteStream : null);
  const remoteAudio = useStream(call.remoteStream);
  const localVideo = useStream(localHasVideo ? call.localStream : null);
  const live = call.phase !== "ended";
  const kind = call.video ? "video" : "voice";

  return <section className={`call-panel${showVideo ? " has-video" : ""}`} role={ringing ? "alertdialog" : "region"}
    aria-label={ringing ? `Incoming ${kind} call from ${peerName}` : `Call with ${peerName}`} aria-live="polite">
    {/* Remote audio plays for voice and video calls alike; the <video> below is muted so it is not heard twice. */}
    <audio ref={remoteAudio} autoPlay />
    {showVideo
      ? <video ref={remoteVideo} className="call-remote" autoPlay playsInline muted aria-label={`${peerName}’s video`} />
      : <div className="call-identity"><Avatar name={peerName} size="lg" /><h2>{peerName}</h2>
        {peerHandle && <p className="call-handle">@{peerHandle}</p>}
        {ringing && trust && <p className={`call-trust is-${trust}`}>{TRUST[trust]}</p>}</div>}
    {localHasVideo && <video ref={localVideo} className="call-self" autoPlay playsInline muted aria-label="Your camera" />}
    <p className="call-status" role="status">
      {statusText(call, peerName)}{call.phase === "connected" && call.connectedAt && <> · <Elapsed since={call.connectedAt} /></>}
    </p>
    {live && <div className="call-controls">
      {ringing ? <>
        <button type="button" className="call-button is-accept" disabled={!armed} onClick={() => onAccept({ audioOnly: false })}>
          Accept</button>
        {call.video && <button type="button" className="call-button" disabled={!armed} onClick={() => onAccept({ audioOnly: true })}>
          Answer with audio</button>}
        <button type="button" className="call-button is-end" disabled={!armed} onClick={onDecline}>Decline</button>
      </> : <>
        {call.localStream && <button type="button" className="call-button" aria-pressed={call.muted} onClick={onToggleMute}>
          {call.muted ? "Unmute" : "Mute"}</button>}
        {localHasVideo && <button type="button" className="call-button" aria-pressed={call.cameraOff}
          onClick={onToggleCamera}>{call.cameraOff ? "Camera on" : "Camera off"}</button>}
        <button type="button" className="call-button is-end" onClick={onHangup}>
          {call.phase === "connected" || call.phase === "connecting" ? "End call" : "Cancel"}</button>
      </>}
    </div>}
  </section>;
}
