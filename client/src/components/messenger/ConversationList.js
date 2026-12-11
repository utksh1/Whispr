"use client";

import Link from "next/link";
import { useState } from "react";
import { m } from "motion/react";
import { filterConversations, listTime } from "@/lib/whispr/conversations";
import { attachmentLabel } from "@/lib/whispr/media";
import { Icon } from "@/components/ui/Icon";
import { ConversationListSkeleton } from "@/components/ui/Skeleton";
import { Avatar } from "./Avatar";

const SEARCH_FROM = 4;

function ConversationLink({ item, selected, onNavigate }) {
  const text = item.last.body || (item.last.attachment ? attachmentLabel(item.last.attachment) : item.last.pendingMedia?.name || "");
  const preview = item.last.direction === "out" ? `You: ${text}` : text;
  const unread = item.unread > 0;
  return <Link href={"/app?peer=" + item.accountId} className={`conversation-item${unread ? " is-unread" : ""}`}
    aria-current={selected ? "page" : undefined} onClick={onNavigate}>
    <Avatar name={item.displayName} />
    <span className="conversation-body">
      <span className="conversation-top">
        <strong>{item.displayName}</strong>
        <time dateTime={new Date(item.last.sentAt * 1000).toISOString()}>{listTime(item.last.sentAt)}</time>
      </span>
      <span className="conversation-bottom">
        <span className="conversation-preview">{item.failed && <span className="conversation-failed">Not sent · </span>}{preview}</span>
        {unread && <span className="unread-badge"><span aria-hidden="true">{item.unread > 99 ? "99+" : item.unread}</span>
          <span className="sr-only">{item.unread} unread</span></span>}
      </span>
    </span>
  </Link>;
}

/**
 * @param {{ conversations: Array<object>, archives: Array<{id: string, title: string}>, peer: string|null,
 *   archiveId: string, isLoading?: boolean, onNavigate: (event: Event) => void, onOpenArchive: (id: string) => void }} props
 */
export function ConversationList({ conversations, archives, peer, archiveId, isLoading = false, onNavigate, onOpenArchive }) {
  const [query, setQuery] = useState("");
  const visible = filterConversations(conversations, query);
  return <nav aria-label="Conversations" className="conversation-list scroll-pane">
    {conversations.length >= SEARCH_FROM && <div className="conversation-search">
      <Icon name="search" />
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder="Search conversations" aria-label="Search conversations" />
    </div>}
    {isLoading && <ConversationListSkeleton />}
    {!isLoading && !conversations.length && <div className="conversation-empty">
      <p><strong>No conversations yet.</strong> Find someone by their handle to send the first message.</p>
      <Link className="btn btn-secondary btn-sm" href="/app/contacts"><Icon name="search" />Search the directory</Link>
    </div>}
    {conversations.length > 0 && !visible.length && <p className="conversation-empty">No conversations match “{query.trim()}”.</p>}
    {/* Rows slide to their new place when a message moves a conversation to the top. */}
    <ul className="conversation-items">{visible.map(item => <m.li key={item.accountId} layout="position">
      <ConversationLink item={item} selected={peer === item.accountId} onNavigate={onNavigate} />
    </m.li>)}</ul>
    {archives.length > 0 && <>
      <h2 className="conversation-section">Imported archives</h2>
      <ul className="conversation-items">{archives.map(item => <li key={item.id}>
        <button type="button" className="conversation-item is-archive" aria-pressed={!peer && archiveId === item.id}
          onClick={() => onOpenArchive(item.id)}><span className="archive-icon" aria-hidden="true"><Icon name="archive" /></span>
          <span className="conversation-body"><strong>{item.title}</strong><span className="conversation-preview">Read only</span></span>
        </button>
      </li>)}</ul>
    </>}
  </nav>;
}
