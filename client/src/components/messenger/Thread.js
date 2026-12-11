"use client";

import { memo, useLayoutEffect, useRef, useState } from "react";
import { clockTime, groupByDay, markRuns } from "@/lib/whispr/conversations";
import { Icon } from "@/components/ui/Icon";
import { Attachment } from "./Attachment";

const STATUS_LABELS = {
  saving: "Saving on this device…", queued: "Queued", accepted: "Sent", delivered: "Delivered", expired: "Delivery expired",
  failed: "Could not send", synced: "Sent from another device",
  elsewhere_queued: "Waiting to send on another device", elsewhere_failed: "Not sent from another device",
};
const STATUS_ICONS = {
  saving: "clock", queued: "clock", accepted: "check", delivered: "check_double", expired: "alert", failed: "alert",
  synced: "devices", elsewhere_queued: "clock", elsewhere_failed: "alert",
};
/** Statuses worth seeing on every bubble; settled ones show only at the end of a run. */
const UNSETTLED = new Set(["saving", "queued", "failed", "expired", "elsewhere_queued", "elsewhere_failed"]);
const FAILURE_HINTS = {
  identity_changed: "The contact's identity changed.",
  no_recipient_device: "The contact has no active device.",
  invalid_recipient_device: "A contact device failed verification.",
  fanout_too_large: "The message is too large for all recipient devices.",
  media_local_missing: "The saved file is no longer available on this device.",
};
const STICK_TO_BOTTOM_PX = 120;
const NONE = new Set();
const idsOf = messages => new Set(messages.map(message => message.id));

function Message({ message, first, last, isNew, onRetry, onLoadMedia }) {
  const outgoing = message.direction === "out";
  const label = outgoing ? STATUS_LABELS[message.status] : null;
  const failed = outgoing && message.status === "failed";
  const date = new Date(message.sentAt * 1000);
  // Timestamps inside a run stay readable to screen readers but are hidden visually, to keep runs compact.
  const quiet = !last && !UNSETTLED.has(message.status);
  const classes = ["bubble", outgoing && "from-me", failed && "is-failed", first && "is-first", last && "is-last",
    isNew && "is-new", message.status === "saving" && "is-saving"].filter(Boolean).join(" ");
  return <li className={classes}>
    {message.attachment && onLoadMedia && <Attachment attachment={message.attachment} load={onLoadMedia} />}
    {message.pendingMedia && <p className="bubble-pending"><Icon name="paperclip" />{message.pendingMedia.name}</p>}
    {message.body && <p>{message.body}</p>}
    <small className={`bubble-meta${quiet ? " sr-only" : ""}`}>
      {label && <Icon name={STATUS_ICONS[message.status] ?? "check"} />}
      <time dateTime={date.toISOString()} title={date.toLocaleString()}>{clockTime(message.sentAt)}</time>{label && " · " + label}
    </small>
    {failed && FAILURE_HINTS[message.failure] && <small className="bubble-hint">{FAILURE_HINTS[message.failure]}</small>}
    {failed && onRetry && <button type="button" className="bubble-retry" onClick={() => onRetry(message.id)}>
      <Icon name="refresh" />Retry message</button>}
  </li>;
}

/**
 * Scrollable, day-grouped history. Keeps the view pinned to the newest message unless the reader has
 * scrolled up; always jumps to the bottom when a different conversation opens. Only messages that arrive
 * while the thread is open animate in, never the history that was already there.
 */
export const Thread = memo(function Thread({ threadKey, messages, onRetry, onLoadMedia, emptyTitle, emptyText }) {
  const scroller = useRef(null);
  const openedKey = useRef(null);
  const lastCount = useRef(0);
  // Ids that arrived while this thread was open, so only they animate (not a whole thread on switch).
  const [seen, setSeen] = useState(() => ({ key: threadKey, messages, ids: idsOf(messages), fresh: NONE }));
  if (seen.messages !== messages || seen.key !== threadKey) {
    const arrived = messages.filter(message => message.id && !seen.ids.has(message.id)).map(message => message.id);
    const fresh = seen.key !== threadKey ? NONE : arrived.length ? new Set([...seen.fresh, ...arrived]) : seen.fresh;
    setSeen({ key: threadKey, messages, ids: idsOf(messages), fresh });
  }

  useLayoutEffect(() => {
    const node = scroller.current;
    if (node) {
      const switched = openedKey.current !== threadKey;
      const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < STICK_TO_BOTTOM_PX;
      const sentByMe = messages.length > lastCount.current && messages[messages.length - 1]?.direction === "out";
      if (switched || nearBottom || sentByMe) node.scrollTop = node.scrollHeight;
    }
    openedKey.current = threadKey;
    lastCount.current = messages.length;
  }, [threadKey, messages]);

  const isNew = message => !!message.id && seen.fresh.has(message.id);

  return <div className="thread-scroll scroll-pane" ref={scroller}>
    {!messages.length ? <div className="thread-empty">
      <span className="thread-empty-mark" aria-hidden="true"><Icon name="lock" /></span>
      {emptyTitle && <h3>{emptyTitle}</h3>}<p>{emptyText}</p>
    </div> :
      <div role="log" aria-label="Conversation history" className="thread-log">
        {groupByDay(messages).map(group => <div key={group.day} className="day-group">
          <h3 className="day-divider"><span>{group.label}</span></h3>
          <ol>{markRuns(group.messages).map(({ message, first, last }, index) =>
            <Message key={message.id || `${group.day}:${index}`} message={message} first={first} last={last}
              isNew={isNew(message)} onRetry={onRetry} onLoadMedia={onLoadMedia} />)}</ol>
        </div>)}
      </div>}
  </div>;
});
