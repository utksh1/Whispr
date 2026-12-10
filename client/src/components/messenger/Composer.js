"use client";

import { useEffect, useRef } from "react";
import { MAX_TEXT_BYTES } from "@/lib/whispr/messenger";
import { utf8Length } from "@/lib/whispr/conversations";

const COUNTER_FROM = Math.floor(MAX_TEXT_BYTES * 0.8);
const MAX_ROWS_PX = 180;

/**
 * Message box: Enter sends, Shift+Enter adds a line. The limit is measured in UTF-8 bytes because that
 * is what the encrypted payload carries.
 */
export function Composer({ value, onChange, onSubmit, isBusy, disabledReason, error }) {
  const box = useRef(null);
  const bytes = utf8Length(value);
  const tooLong = bytes > MAX_TEXT_BYTES;
  const canSend = !isBusy && !disabledReason && !!value.trim() && !tooLong;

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

  return <form className="whispr-composer" onSubmit={onSubmit}>
    {disabledReason && <p className="composer-blocked" role="status">{disabledReason}</p>}
    <div className="composer-row">
      <label htmlFor="message-input" className="sr-only">Message</label>
      <textarea id="message-input" ref={box} rows={1} value={value} onChange={event => onChange(event.target.value)}
        onKeyDown={handleKeyDown} placeholder="Write a message"
        aria-describedby="composer-hint" aria-invalid={tooLong || undefined} />
      <button type="submit" className="composer-send" disabled={!canSend} aria-label="Send message">
        {isBusy ? "Sending…" : "Send"}
      </button>
    </div>
    <p id="composer-hint" className="composer-hint">
      <span>Enter to send · Shift+Enter for a new line</span>
      {bytes >= COUNTER_FROM && <span className={tooLong ? "is-over" : ""}>{bytes.toLocaleString()} / {MAX_TEXT_BYTES.toLocaleString()} bytes</span>}
    </p>
    {error && <p role="alert" className="auth-error">{error}</p>}
  </form>;
}
