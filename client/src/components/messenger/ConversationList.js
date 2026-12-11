"use client";

import Link from "next/link";
import { useState } from "react";
import { filterConversations, listTime } from "@/lib/whispr/conversations";
import { attachmentLabel } from "@/lib/whispr/media";
import { ConversationListSkeleton } from "@/components/ui/Skeleton";
import { Avatar } from "./Avatar";

function ConversationLink({ item, selected, onNavigate }) {
  const text = item.last.body || (item.last.attachment ? attachmentLabel(item.last.attachment) : item.last.pendingMedia?.name || "");
  const preview = item.last.direction === "out" ? `You: ${text}` : text;
  return <Link href={"/app?peer=" + item.accountId} className="conversation-item"
    aria-current={selected ? "page" : undefined} onClick={onNavigate}>
    <Avatar name={item.displayName} />
    <span className="conversation-body">
      <span className="conversation-top">
        <strong>{item.displayName}</strong>
        <time dateTime={new Date(item.last.sentAt * 1000).toISOString()}>{listTime(item.last.sentAt)}</time>
      </span>
      <span className="conversation-preview">{item.failed ? "Not sent · " : ""}{preview}</span>
    </span>
    {item.unread > 0 && <span className="unread-badge"><span aria-hidden="true">{item.unread > 99 ? "99+" : item.unread}</span>
      <span className="sr-only">{item.unread} unread</span></span>}
  </Link>;
}

/**
 * @param {{ conversations: Array<object>, archives: Array<{id: string, title: string}>, peer: string|null,
 *   archiveId: string, isLoading?: boolean, onNavigate: (event: Event) => void, onOpenArchive: (id: string) => void }} props
 */
export function ConversationList({ conversations, archives, peer, archiveId, isLoading = false, onNavigate, onOpenArchive }) {
  const [query, setQuery] = useState("");
  const visible = filterConversations(conversations, query);
  return <nav aria-label="Conversations" className="whispr-conversations">
    <div className="conversations-head">
      <h2>Conversations</h2>
      {conversations.length > 3 && <input type="search" className="conversations-search" value={query}
        onChange={event => setQuery(event.target.value)} placeholder="Search" aria-label="Search conversations" />}
    </div>
    {isLoading && <ConversationListSkeleton />}
    {!isLoading && !conversations.length && <div className="conversations-empty">
      <p>No conversations yet.</p>
      <Link className="workspace-link" href="/app/contacts">Find someone by handle ↗</Link>
    </div>}
    {conversations.length > 0 && !visible.length && <p className="conversations-empty">No conversations match “{query.trim()}”.</p>}
    <ul className="conversation-items">{visible.map(item => <li key={item.accountId}>
      <ConversationLink item={item} selected={peer === item.accountId} onNavigate={onNavigate} />
    </li>)}</ul>
    {archives.length > 0 && <>
      <h2 className="archives-heading">Imported archives</h2>
      <ul className="conversation-items">{archives.map(item => <li key={item.id}>
        <button type="button" className="conversation-item archive-item" aria-pressed={!peer && archiveId === item.id}
          onClick={() => onOpenArchive(item.id)}>{item.title}</button>
      </li>)}</ul>
    </>}
  </nav>;
}
