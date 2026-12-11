"use client";

import { memo, useLayoutEffect, useRef } from "react";
import { clockTime, groupByDay } from "@/lib/whispr/conversations";
import { Attachment } from "./Attachment";

const STATUS_LABELS = {
  saving: "Saving on this device…", queued: "Queued", accepted: "Sent", delivered: "Delivered", expired: "Delivery expired",
  failed: "Could not send", synced: "Sent from another device",
  elsewhere_queued: "Waiting to send on another device", elsewhere_failed: "Not sent from another device",
};
const FAILURE_HINTS = {
  identity_changed: "The contact's identity changed.",
  no_recipient_device: "The contact has no active device.",
  invalid_recipient_device: "A contact device failed verification.",
  fanout_too_large: "The message is too large for all recipient devices.",
  media_local_missing: "The saved file is no longer available on this device.",
};
const STICK_TO_BOTTOM_PX = 120;

function Message({ message, onRetry, onLoadMedia }) {
  const outgoing = message.direction === "out";
  const label = outgoing ? STATUS_LABELS[message.status] : null;
  const failed = outgoing && message.status === "failed";
  const date = new Date(message.sentAt * 1000);
  return <li className={`bubble${outgoing ? " from-me" : ""}${failed ? " is-failed" : ""}`}>
    {message.attachment && onLoadMedia && <Attachment attachment={message.attachment} load={onLoadMedia} />}
    {message.pendingMedia && <p>{message.pendingMedia.name}</p>}
    {message.body && <p>{message.body}</p>}
    <small><time dateTime={date.toISOString()} title={date.toLocaleString()}>{clockTime(message.sentAt)}</time>
      {label && " · " + label}</small>
    {failed && FAILURE_HINTS[message.failure] && <small className="bubble-hint">{FAILURE_HINTS[message.failure]}</small>}
    {failed && onRetry && <button type="button" className="bubble-retry" onClick={() => onRetry(message.id)}>Retry message</button>}
  </li>;
}

/**
 * Scrollable, day-grouped history. Keeps the view pinned to the newest message unless the reader has
 * scrolled up; always jumps to the bottom when a different conversation opens.
 */
export const Thread = memo(function Thread({ threadKey, messages, onRetry, onLoadMedia, emptyTitle, emptyText }) {
  const scroller = useRef(null);
  const openedKey = useRef(null);
  const lastCount = useRef(0);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const switched = openedKey.current !== threadKey;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < STICK_TO_BOTTOM_PX;
    const sentByMe = messages.length > lastCount.current && messages[messages.length - 1]?.direction === "out";
    if (switched || nearBottom || sentByMe) node.scrollTop = node.scrollHeight;
    openedKey.current = threadKey;
    lastCount.current = messages.length;
  }, [threadKey, messages]);

  return <div className="thread-scroll" ref={scroller}>
    {!messages.length ? <div className="thread-empty">{emptyTitle && <h3>{emptyTitle}</h3>}<p>{emptyText}</p></div> :
      <div role="log" aria-label="Conversation history" className="whispr-thread">
        {groupByDay(messages).map(group => <div key={group.day} className="day-group">
          <h3 className="day-divider"><span>{group.label}</span></h3>
          <ol>{group.messages.map((message, index) =>
            <Message key={message.id || `${group.day}:${index}`} message={message} onRetry={onRetry}
              onLoadMedia={onLoadMedia} />)}</ol>
        </div>)}
      </div>}
  </div>;
});
