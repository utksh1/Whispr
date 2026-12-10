"use client";

import { useEffect, useRef } from "react";
import { MAX_TEXT_BYTES } from "@/lib/whispr/messenger";
import { utf8Length } from "@/lib/whispr/conversations";
import { formatBytes, MAX_MEDIA_BYTES } from "@/lib/whispr/media";

const COUNTER_FROM = Math.floor(MAX_TEXT_BYTES * 0.8);
const MAX_ROWS_PX = 180;

/**
 * Message box: Enter sends, Shift+Enter adds a line. The limit is measured in UTF-8 bytes because that
 * is what the encrypted payload carries. With `onFile`, one file can be attached (encrypted on send).
 */
export function Composer({ value, onChange, onSubmit, isBusy, busyLabel = "Sending…", disabledReason, error, file, onFile }) {
  const box = useRef(null);
  const picker = useRef(null);
  const bytes = utf8Length(value);
  const tooLong = bytes > MAX_TEXT_BYTES;
  const fileTooLarge = !!file && file.size > MAX_MEDIA_BYTES;
  const canSend = !isBusy && !disabledReason && (!!value.trim() || !!file) && !tooLong && !fileTooLarge;

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = Math.min(node.scrollHeight, MAX_ROWS_PX) + "px";
  }, [value]);

  function handleKeyDown(event) {
    // keyCode 229 covers Safari, which reports the IME-confirming Enter with isComposing already false.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (canSend) event.currentTarget.form.requestSubmit();
  }

  function handlePick(event) {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (picked) onFile(picked);
  }

  return <form className="whispr-composer" onSubmit={onSubmit}>
    {disabledReason && <p className="composer-blocked" role="status">{disabledReason}</p>}
    {file && <div className={`composer-file${fileTooLarge ? " is-over" : ""}`}>
      <span className="composer-file-name">{file.name}</span>
      <small>{fileTooLarge ? `Larger than ${formatBytes(MAX_MEDIA_BYTES)}` : formatBytes(file.size)}</small>
      <button type="button" onClick={() => onFile(null)} disabled={isBusy} aria-label={`Remove ${file.name}`}>Remove</button>
    </div>}
    <div className="composer-row">
      {onFile && <>
        <input ref={picker} id="message-file" type="file" className="sr-only" tabIndex={-1} onChange={handlePick}
          aria-label="Attach a file" />
        <button type="button" className="composer-attach" disabled={isBusy || !!disabledReason}
          onClick={() => picker.current?.click()} aria-label="Attach a photo or file">+</button>
      </>}
      <label htmlFor="message-input" className="sr-only">Message</label>
      <textarea id="message-input" ref={box} rows={1} value={value} onChange={event => onChange(event.target.value)}
        onKeyDown={handleKeyDown} placeholder="Write a message"
        aria-describedby="composer-hint" aria-invalid={tooLong || undefined} />
      <button type="submit" className="composer-send" disabled={!canSend} aria-label="Send message">
        {isBusy ? busyLabel : "Send"}
      </button>
    </div>
    <p id="composer-hint" className="composer-hint">
      <span>Enter to send · Shift+Enter for a new line</span>
      {bytes >= COUNTER_FROM && <span className={tooLong ? "is-over" : ""}>{bytes.toLocaleString()} / {MAX_TEXT_BYTES.toLocaleString()} bytes</span>}
    </p>
    {error && <p role="alert" className="auth-error">{error}</p>}
  </form>;
}
