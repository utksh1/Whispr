"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { AUTOLOAD_BYTES, formatBytes, mediaKind, saveName } from "@/lib/whispr/media";

const ERRORS = {
  media_expired: "No longer on the server (media is kept for 14 days).",
  media_corrupt: "This file failed its integrity check.",
};
const MAX_PREVIEW_PX = 320;

/** Fits the preview inside the bubble while keeping the image's aspect ratio. */
function previewSize({ width, height }) {
  if (!width || !height) return {};
  const scale = Math.min(1, MAX_PREVIEW_PX / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * One encrypted attachment. Images load (and are kept in this browser) as soon as they are shown;
 * video, audio and other files load when asked. Non-media files are only ever downloaded, never opened.
 */
export function Attachment({ attachment, load }) {
  const kind = mediaKind(attachment.type);
  // `done` is the attempt the url or error belongs to; until it catches up, the attachment is loading.
  const [state, setState] = useState({ url: "", error: "", done: 0 });
  // Small images load as soon as they are shown; each later attempt (Load, Try again) bumps the counter.
  const [attempt, setAttempt] = useState(kind === "image" && attachment.size <= AUTOLOAD_BYTES ? 1 : 0);
  // Every sync re-reads messages as new objects: key the download on the file's ID, not the object.
  const id = attachment.id;
  const fetchFile = useEffectEvent(() => load(attachment));

  useEffect(() => {
    if (!attempt) return undefined;
    let url = "";
    let cancelled = false;
    fetchFile().then(blob => {
      if (cancelled) return;
      url = URL.createObjectURL(blob);
      setState({ url, error: "", done: attempt });
    }, error => {
      if (!cancelled) setState({ url: "", error: ERRORS[error.message] ?? "Could not load this file.", done: attempt });
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, attempt]);

  const size = formatBytes(attachment.size);
  const loading = attempt > 0 && state.done !== attempt;
  if (state.error && !loading) {
    return <div className="attachment attachment-file"><span>{attachment.name}</span><small role="status">{state.error}</small>
      <button type="button" className="attachment-action" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>;
  }
  if (kind === "image" && (attempt || state.url)) {
    const box = previewSize(attachment);
    return <figure className="attachment attachment-image" style={box}>
      {state.url
        ? <a href={state.url} download={saveName(attachment)} title={`Save ${attachment.name}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a decrypted blob URL cannot go through next/image */}
          <img src={state.url} alt={attachment.name} width={box.width} height={box.height} />
        </a>
        : <div className="attachment-placeholder" role="status" aria-label={`Loading ${attachment.name}`}
          style={attachment.thumb ? { backgroundImage: `url(data:image/jpeg;base64,${toBase64(attachment.thumb)})` } : undefined} />}
    </figure>;
  }
  if (state.url && kind === "video") {
    return <video className="attachment attachment-video" src={state.url} controls preload="metadata" aria-label={attachment.name} />;
  }
  if (state.url && kind === "audio") {
    return <audio className="attachment attachment-audio" src={state.url} controls aria-label={attachment.name} />;
  }
  return <div className="attachment attachment-file">
    <span className="attachment-name">{attachment.name}</span><small>{size}</small>
    {state.url
      ? <a className="attachment-action" href={state.url} download={saveName(attachment)}>Save file</a>
      : <button type="button" className="attachment-action" disabled={loading} onClick={() => setAttempt(n => n + 1)}>
        {loading ? "Decrypting…" : kind === "file" ? "Download" : `Load ${kind}`}</button>}
  </div>;
}

/** Thumbnails are stored base64url; CSS data URLs need standard base64. */
const toBase64 = value => value.replace(/-/g, "+").replace(/_/g, "/");
