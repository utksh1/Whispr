"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/Page";
import { ListSkeleton } from "@/components/ui/Skeleton";
import { apiRequest } from "@/lib/whispr/api";
import { summarizeConversations } from "@/lib/whispr/conversations";

/** Builds the feed from things this browser can see: devices awaiting approval and local message state. */
async function collect(vault, signal) {
  const [{ devices }, messages, contacts, reads, recovery] = await Promise.all([
    apiRequest("/v1/devices", { signal }), vault.list("message"), vault.list("contact"), vault.list("read"),
    vault.get("meta", "recovery"),
  ]);
  const conversations = summarizeConversations(messages, contacts, reads);
  return [
    ...devices.filter(device => device.status === "pending" && !device.current).map(device => ({
      key: "device:" + device.id, icon: "devices", tone: "attention",
      title: `“${device.label}” is waiting for approval`,
      text: "If you started this setup, compare its pairing code and approve it. If not, revoke it.",
      href: "/app/security", action: "Review device",
    })),
    ...conversations.filter(item => item.failed).map(item => ({
      key: "failed:" + item.accountId, icon: "refresh", tone: "attention",
      title: `A message to ${item.displayName} was not sent`, text: "Open the conversation to see why and retry.",
      href: "/app?peer=" + item.accountId, action: "Open conversation",
    })),
    ...conversations.filter(item => item.unread > 0).map(item => ({
      key: "unread:" + item.accountId, icon: "chat", tone: "info",
      title: `${item.unread} unread from ${item.displayName}`, text: item.last.direction === "in" ? item.last.body : "",
      href: "/app?peer=" + item.accountId, action: "Read",
    })),
    ...(recovery ? [] : [{
      key: "recovery", icon: "key", tone: "info", title: "No recovery file saved from this browser",
      text: "A recovery file and its key let you restore your account identity if you lose every device.",
      href: "/app/security", action: "Create recovery file",
    }]),
  ];
}

export function ActivityFeed({ vault }) {
  const [state, setState] = useState({ status: "loading", items: [] });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    collect(vault, controller.signal)
      .then(items => setState({ status: "ready", items }))
      .catch(() => { if (!controller.signal.aborted) setState({ status: "error", items: [] }); });
    return () => controller.abort();
  }, [vault, attempt]);

  if (state.status === "loading") return <ListSkeleton label="Checking for updates" />;
  if (state.status === "error") return <EmptyState icon="alert" tone="danger" role="alert" title="Could not load activity"
    action={<button type="button" className="btn btn-secondary" onClick={() => setAttempt(value => value + 1)}><Icon name="refresh" />Try again</button>}>
    <p>Check your connection and try again.</p>
  </EmptyState>;
  if (!state.items.length) return <EmptyState icon="check_double" tone="success" title="You’re all caught up">
    <p>New device requests, unread conversations and unsent messages show up here.</p>
  </EmptyState>;
  return <ul className="row-list activity-list">{state.items.map(item => <li key={item.key} className={`row can-wrap activity-item is-${item.tone}`}>
    <span className="activity-icon" aria-hidden="true"><Icon name={item.icon} /></span>
    <div className="row-main">
      <h2 className="row-title">{item.title}</h2>
      {item.text && <p className="activity-text">{item.text}</p>}
    </div>
    <Link className="btn btn-secondary btn-sm" href={item.href}>{item.action}<Icon name="arrow_right" className="btn-arrow" /></Link>
  </li>)}</ul>;
}
