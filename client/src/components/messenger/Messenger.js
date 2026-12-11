"use client";

import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence } from "motion/react";
import { io } from "socket.io-client";
import { API_ORIGIN, apiRequest } from "@/lib/whispr/api";
import { latestIncomingAt, summarizeConversations } from "@/lib/whispr/conversations";
import { rotatePrekey } from "@/lib/whispr/device";
import {
  deleteConversation, loadContact, markRead, queueMessage, retryMessage, sweepMailbox, syncOutbox, updateTrust, UUID,
} from "@/lib/whispr/messenger";
import { createCallController } from "@/lib/whispr/call-controller";
import { notificationState, notifyIncomingCall, notifyNewMessages } from "@/lib/whispr/preferences";
import { receiveHistory } from "@/lib/whispr/history";
import { loadAttachment, MAX_MEDIA_BYTES, prepareMedia } from "@/lib/whispr/media";
import { enablePush } from "@/lib/whispr/push";
import { withAccountLock } from "@/lib/whispr/vault";
import { Avatar } from "./Avatar";
import { CallPanel } from "./CallPanel";
import { Composer } from "./Composer";
import { ConversationList } from "./ConversationList";
import { IdentityPanel } from "./IdentityPanel";
import { Thread } from "./Thread";
import { useRegisterCommands } from "@/components/ui/CommandPalette";
import { useConfirm } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { ThreadSkeleton } from "@/components/ui/Skeleton";
import { pollDelay } from "@/lib/whispr/poll-schedule";

const RESWEEP_MS = 60000;
/**
 * Hosts without a long-lived server (serverless) have no socket hints; then the page polls instead,
 * on the schedule in poll-schedule.js (fast while in use, slower when quiet or in a background tab).
 */
const REALTIME = process.env.NEXT_PUBLIC_WHISPR_REALTIME !== "off";
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "focus"];
const CONTACT_RETRY_MS = 5000;
// `loaded` turns true once this browser's history has been read, so an empty inbox is never shown before then.
const EMPTY = { messages: [], contacts: [], archives: [], reads: [], loaded: false };
const CONNECTION_TEXT = { connecting: "Connecting…", live: "Connected", polling: "Checking for messages every few seconds",
  offline: "Reconnecting — messages send when you are back online" };

function usePageVisible() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

function useUnreadTitle(total) {
  useEffect(() => {
    document.title = total ? `(${total}) Whispr` : "Whispr";
    return () => { document.title = "Whispr"; };
  }, [total]);
}

const HISTORY_FAILED = "Could not copy history from your other device yet. Sync will try again.";

/** Merges waiting history copies; a failure here never stops messaging, only reports itself. */
async function takeHistory(vault, account, local, keys) {
  try {
    return historyStatus(await receiveHistory(vault, account, local, keys));
  } catch (historyError) {
    if (historyError.status === 401 || historyError.status === 403) throw historyError;
    return HISTORY_FAILED;
  }
}

const KEEPS_METADATA = {
  title: "Send this file as it is?",
  body: "Whispr re-encodes most photos to remove hidden details, but not this file. Photos and videos in this format can include where and when they were taken.",
  confirmLabel: "Send anyway",
};
const UPLOAD_ERRORS = {
  media_too_large: "Files can be up to 25 MB.",
  media_empty: "That file is empty.",
  media_quota_exceeded: "You have sent a lot of files today. Try again tomorrow.",
  media_disabled: "This server does not accept files.",
};

function historyStatus({ messages, discarded }) {
  if (discarded) return "A history copy from another device failed verification and was discarded.";
  if (!messages) return "History from your other device is up to date.";
  return `Copied ${messages} ${messages === 1 ? "message" : "messages"} from your other device.`;
}

/** Re-registers this browser for background alerts once per visit when the user has alerts on. */
function useBackgroundAlerts() {
  useEffect(() => {
    if (notificationState() === "on") enablePush();
  }, []);
}

function ConnectionBadge({ connection }) {
  return <span className={`connection is-${connection}`} role="status">
    <span className="connection-dot" aria-hidden="true" />{CONNECTION_TEXT[connection]}
  </span>;
}

/** Conversations become palette commands, so ⌘K can jump to anyone you have talked to, from any page. */
function useConversationCommands(conversations) {
  const commands = useMemo(() => conversations.map(item => ({
    id: "conv:" + item.accountId, label: item.displayName, hint: item.handle ? "@" + item.handle : undefined,
    icon: "chat", href: "/app?peer=" + item.accountId, group: "Conversations",
  })), [conversations]);
  useRegisterCommands("conversations", commands);
}

export function Messenger({ data, refresh, state }) {
  const { vault, local } = state;
  const account = data.account.id;
  const query = useSearchParams();
  const requested = query.get("peer") || "";
  const peer = UUID.test(requested) && requested !== account ? requested : null;
  const router = useRouter();
  const confirm = useConfirm();
  const visible = usePageVisible();
  useBackgroundAlerts();
  const seenIncoming = useRef(null);
  const reloadSeq = useRef(0);
  const focusTarget = useRef({ list: null, thread: null });
  const [snapshot, setSnapshot] = useState(EMPTY);
  const [selection, setSelection] = useState(null);
  const [contactAttempt, setContactAttempt] = useState(0);
  const [drafts, setDrafts] = useState({});
  const [archiveId, setArchiveId] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);
  const sendingRef = useRef(false);
  const [savingMessages, setSavingMessages] = useState([]);
  const [files, setFiles] = useState({});
  const [mediaEnabled, setMediaEnabled] = useState(false);
  const [call, setCall] = useState(null);
  const [callsReady, setCallsReady] = useState(false);
  const calls = useRef(null);
  const contactsRef = useRef([]);
  // When the user, a new message or a call last showed signs of life; quiet pages poll less often.
  const lastActivity = useRef(0);
  const inCall = useRef(false);
  const [connection, setConnection] = useState(REALTIME ? "connecting" : "polling");

  const draft = drafts[peer] || "";
  const setDraft = value => setDrafts(previous => ({ ...previous, [peer]: value }));
  const file = files[peer] || null;
  const setFile = value => setFiles(previous => ({ ...previous, [peer]: value }));
  const loadMedia = useCallback(attachment => loadAttachment(vault, attachment), [vault]);

  const makeCallController = useEffectEvent(() => {
    const nameOf = id => contactsRef.current.find(contact => contact.accountId === id)?.displayName || "Someone";
    return createCallController({
      vault, account, local, getKeys: () => vault.getKeys(local.id), withLock: task => withAccountLock(account, task),
      onChange: setCall, onIncoming: incoming => notifyIncomingCall(nameOf(incoming.peer)),
    });
  });

  // One call controller per browser (a Web Lock elects one tab), so tabs never take each other's signals;
  // another tab takes over when that one closes. Recreated only for a different account or device.
  useEffect(() => {
    let stopped = false;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    navigator.locks.request(`whispr-calls-${account}`, async () => {
      if (stopped) return;
      const controller = makeCallController();
      calls.current = controller;
      setCallsReady(true);
      controller.poll().catch(() => {});
      await held;
      controller.dispose();
      calls.current = null;
    }).catch(() => {});
    return () => {
      stopped = true;
      setCallsReady(false);
      release();
    };
  }, [account, local.id]);

  useEffect(() => {
    let active = true;
    apiRequest("/v1/media").then(settings => { if (active) setMediaEnabled(settings.enabled === true); }, () => {});
    return () => { active = false; };
  }, []);

  /** Reads the vault and publishes a snapshot; a slower, older read never overwrites a newer one. */
  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    const [messages, contacts, archives, reads] = await Promise.all([
      vault.list("message"), vault.list("contact"), vault.list("archive"), vault.list("read"),
    ]);
    if (seq !== reloadSeq.current) return;
    const sorted = [...messages].sort((a, b) => a.sentAt - b.sentAt);
    const incoming = sorted.filter(message => message.direction === "in");
    if (seenIncoming.current) {
      if (incoming.some(message => !seenIncoming.current.has(message.id))) lastActivity.current = Date.now();
      const nameOf = id => contacts.find(contact => contact.accountId === id)?.displayName || "a contact";
      // Messages copied from another device are old news there; they raise no alert here.
      notifyNewMessages(incoming.filter(message => !message.imported && !seenIncoming.current.has(message.id))
        .map(message => nameOf(message.peer)));
    }
    seenIncoming.current = new Set(incoming.map(message => message.id));
    contactsRef.current = contacts;
    setSnapshot({ messages: sorted, contacts, archives, reads, loaded: true });
  }, [vault]);

  // A ringing or connected call needs its signals promptly.
  useEffect(() => {
    inCall.current = call !== null;
    if (call) lastActivity.current = Date.now();
  }, [call]);

  // Show saved history straight away; the first network sync can take seconds on a slow link.
  useEffect(() => {
    reload().catch(() => {
      setSnapshot(previous => ({ ...previous, loaded: true }));
      setStatus("Could not read local history.");
    });
  }, [reload]);

  const inSession = useCallback(task => withAccountLock(account, async () => {
    const current = await apiRequest("/v1/me");
    if (current.account.id !== account || current.device?.id !== local.id || current.device.status !== "active" ||
        current.profile.identityKey !== local.identityKey) {
      await refresh();
      throw new Error("session_changed");
    }
    return task();
  }), [account, local.id, local.identityKey, refresh]);

  const sync = useCallback(async () => {
    try {
      await inSession(async () => {
        const keys = await rotatePrekey(vault, account, local);
        const { skipped, history } = await sweepMailbox(vault, account, local, keys);
        await syncOutbox(vault, account, local, keys);
        const copied = history ? await takeHistory(vault, account, local, keys) : "";
        setStatus(skipped ? "Some messages could not be verified. They remain in the mailbox." : copied);
      });
    } catch (syncError) {
      if (syncError.status === 401 || syncError.status === 403) await refresh();
      setStatus("Sync paused. Messages already saved are available on this device.");
    } finally {
      await reload().catch(() => setStatus("Could not read local history."));
    }
  }, [account, inSession, local, refresh, reload, vault]);

  useEffect(() => {
    let stopped = false;
    let running = false;
    let again = false;
    async function sweep() {
      if (stopped) return;
      if (running) { again = true; return; }
      running = true;
      do {
        again = false;
        await sync();
      } while (again && !stopped);
      running = false;
    }
    const pollCalls = () => { calls.current?.poll().catch(() => {}); };
    let socket = null;
    let timer;
    let markActive = null;
    let onVisible = null;
    if (REALTIME) {
      socket = io(API_ORIGIN, { transports: ["websocket"], withCredentials: true });
      for (const event of ["connect", "mailbox", "receipt"]) socket.on(event, sweep);
      socket.on("connect", () => setConnection("live"));
      socket.on("disconnect", () => setConnection("offline"));
      socket.on("connect_error", () => setConnection("offline"));
      socket.on("revoked", () => refresh());
      socket.on("signal", pollCalls);
      socket.on("connect", pollCalls);
      timer = setInterval(sweep, RESWEEP_MS);
    } else {
      lastActivity.current = Date.now();
      const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(tick, pollDelay({ visible: document.visibilityState === "visible",
          idleMs: Date.now() - lastActivity.current, inCall: inCall.current }));
      };
      const tick = () => {
        if (stopped) return;
        sweep();
        pollCalls();
        schedule();
      };
      markActive = () => { lastActivity.current = Date.now(); };
      // Back in view after a slow background interval: check now rather than at the next tick.
      onVisible = () => {
        if (document.visibilityState !== "visible") return;
        markActive();
        tick();
      };
      for (const event of ACTIVITY_EVENTS) window.addEventListener(event, markActive, { passive: true });
      document.addEventListener("visibilitychange", onVisible);
      schedule();
    }
    window.addEventListener("online", sweep);
    sweep();
    return () => {
      stopped = true;
      socket?.disconnect();
      clearInterval(timer);
      clearTimeout(timer);
      window.removeEventListener("online", sweep);
      for (const event of ACTIVITY_EVENTS) if (markActive) window.removeEventListener(event, markActive);
      if (onVisible) document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, sync]);

  // Load and pin the open contact's keys; on failure keep retrying so sending recovers after an outage.
  useEffect(() => {
    if (!peer) return;
    let cancelled = false;
    let retry;
    inSession(() => loadContact(vault, peer)).then(contact => {
      if (!cancelled) setSelection({ peer, contact });
    }).catch(() => {
      if (cancelled) return;
      setSelection(previous => (previous?.peer === peer && previous.contact ? previous : { peer, error: true }));
      retry = setTimeout(() => setContactAttempt(value => value + 1), CONTACT_RETRY_MS);
    });
    return () => { cancelled = true; clearTimeout(retry); };
  }, [inSession, peer, vault, contactAttempt]);

  const allMessages = useMemo(() => {
    const saved = new Set(snapshot.messages.map(message => message.id));
    return [...snapshot.messages, ...savingMessages.filter(message => !saved.has(message.id))]
      .sort((a, b) => a.sentAt - b.sentAt);
  }, [snapshot.messages, savingMessages]);
  const conversation = useMemo(() => (peer ? allMessages.filter(message => message.peer === peer) : []),
    [peer, allMessages]);
  const latestIncoming = useMemo(() => latestIncomingAt(conversation), [conversation]);
  const readAt = snapshot.reads.find(read => read.peer === peer)?.at ?? 0;

  useEffect(() => {
    if (!peer || !visible || latestIncoming <= readAt) return;
    withAccountLock(account, () => markRead(vault, peer, latestIncoming)).then(() => setSnapshot(previous => ({
      ...previous, reads: [...previous.reads.filter(read => read.peer !== peer), { peer, at: latestIncoming }],
    }))).catch(() => setStatus("Could not update read status on this device."));
  }, [account, peer, visible, latestIncoming, readAt, vault]);

  const conversations = useMemo(() => summarizeConversations(allMessages, snapshot.contacts, snapshot.reads),
    [allMessages, snapshot.contacts, snapshot.reads]);
  const archives = useMemo(() => snapshot.archives.flatMap(item => item.conversations.map((archived, index) =>
    ({ ...archived, id: item.id + ":" + index }))), [snapshot.archives]);
  useUnreadTitle(conversations.reduce((total, item) => total + item.unread, 0));
  useConversationCommands(conversations);

  const current = selection?.peer === peer ? selection : null;
  const savedContact = snapshot.contacts.find(contact => contact.accountId === peer);
  const peerName = current?.contact?.pin.displayName || savedContact?.displayName || "Conversation";
  const peerHandle = current?.contact?.pin.handle || savedContact?.handle;
  const activeArchive = !peer ? archives.find(item => item.id === archiveId) : null;
  const view = peer || activeArchive ? "thread" : "list";
  const canCall = callsReady && !!current?.contact && !current.contact.changed && (!call || call.phase === "ended");
  const callContact = call ? snapshot.contacts.find(contact => contact.accountId === call.peer) : null;
  const callName = callContact?.displayName || "Someone";
  // A caller you have never exchanged messages with is flagged before you answer: display names are not unique.
  const callTrust = callContact?.verified ? "verified"
    : call && snapshot.messages.some(message => message.peer === call.peer) ? "unverified" : "unknown";
  const disabledReason = !current ? "Loading contact keys…"
    : !current.contact ? "Could not load this contact’s keys. Retrying; saved messages are still shown."
    : current.contact.changed ? "Sending is blocked until you review the contact’s new identity above." : "";

  // When the visible pane changes (the phone layout hides the other one), move focus to the new pane's heading.
  const viewKey = view + ":" + (peer || archiveId);
  const previousView = useRef(viewKey);
  useEffect(() => {
    if (previousView.current === viewKey) return;
    previousView.current = viewKey;
    focusTarget.current[view]?.focus({ preventScroll: true });
  }, [view, viewKey]);

  const handleRetry = useCallback(async id => {
    setError("");
    try {
      await inSession(() => retryMessage(vault, local, id));
      await sync();
    } catch { setError("Could not retry this message. If the contact’s identity changed, verify it first."); }
  }, [inSession, local, sync, vault]);

  function startCall(video) {
    if (peer) calls.current?.start(peer, { video }).catch(() => {});
  }

  async function handleSend(event) {
    event.preventDefault();
    if (!peer || !current?.contact || current.contact.changed || sendingRef.current) return;
    const text = draft;
    const sending = file;
    if (!text.trim() && !sending) return;
    const id = crypto.randomUUID();
    const expected = current.contact.pin;
    sendingRef.current = true;
    setIsSending(true);
    setError("");
    setSavingMessages(previous => [...previous, { id, device: local.id, peer, direction: "out", body: text,
      sentAt: Math.floor(Date.now() / 1000), status: "saving", ...(sending ? { pendingMedia: { name: sending.name } } : {}) }]);
    setDrafts(previous => ({ ...previous, [peer]: "" }));
    setFiles(previous => ({ ...previous, [peer]: null }));
    try {
      // Let the browser paint the saving bubble before image processing starts.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (sending) {
        const prepared = await prepareMedia(sending);
        if (!prepared.bytes.length) throw new Error("media_empty");
        if (prepared.bytes.length > MAX_MEDIA_BYTES) throw new Error("media_too_large");
        if (prepared.keepsMetadata && !(await confirm(KEEPS_METADATA))) {
          throw new Error("media_cancelled");
        }
        // The local copy is encrypted by the vault and kept until upload succeeds.
        await withAccountLock(account, async () => {
          const pendingMedia = { name: prepared.name, type: prepared.type,
            ...(prepared.width === undefined ? {} : { width: prepared.width }),
            ...(prepared.height === undefined ? {} : { height: prepared.height }),
            ...(prepared.thumb === undefined ? {} : { thumb: prepared.thumb }) };
          const message = await queueMessage(vault, local, peer, text, expected, undefined,
            { id, pendingMedia, bytes: prepared.bytes });
          reloadSeq.current += 1;
          setSnapshot(previous => ({ ...previous, messages: [...previous.messages.filter(item => item.id !== id), message] }));
        });
      } else {
        const message = await withAccountLock(account, () => queueMessage(vault, local, peer, text, expected, undefined, { id }));
        reloadSeq.current += 1;
        setSnapshot(previous => ({ ...previous, messages: [...previous.messages.filter(item => item.id !== id), message] }));
      }
    } catch (sendError) {
      if (sendError.message !== "media_cancelled") setError(sendError.message === "identity_changed"
        ? "This contact’s identity changed. Check its safety number before sending."
        : UPLOAD_ERRORS[sendError.message] ?? "Could not save this message on this device. Try again.");
      setDrafts(previous => ({ ...previous, [peer]: [text, previous[peer]].filter(Boolean).join("\n") }));
      if (sending) setFiles(previous => previous[peer] ? previous : { ...previous, [peer]: sending });
      return;
    } finally {
      setSavingMessages(previous => previous.filter(message => message.id !== id));
      sendingRef.current = false;
      setIsSending(false);
    }
    sync();
  }

  async function handleIdentity(action) {
    try {
      await inSession(async () => {
        await updateTrust(vault, peer, current.contact.directory, action);
        setSelection({ peer, contact: await loadContact(vault, peer) });
      });
      await sync();
    } catch { setError("Could not update identity. Check the current safety number and try again."); }
  }

  async function handleDelete() {
    const queued = conversation.some(message => message.status === "queued" || message.status === "failed");
    const warning = queued ? " Messages that have not been sent yet will be discarded." : "";
    const confirmed = await confirm({ title: `Delete your conversation with ${peerName}?`, tone: "danger", confirmLabel: "Delete",
      body: `This removes it from this browser only. Your other devices keep their copies.${warning}` });
    if (!confirmed) return;
    try {
      await withAccountLock(account, () => deleteConversation(vault, peer));
      router.replace("/app");
      await reload();
    } catch { setError("Could not delete this conversation. Try again."); }
  }

  function handleNavigate() {
    setArchiveId("");
    setError("");
  }

  function handleOpenArchive(id) {
    setArchiveId(id);
    setError("");
    router.replace("/app");
  }

  const verified = current?.contact?.pin.verified && !current.contact.changed;
  return <div className="messenger" data-view={view}>
    <AnimatePresence>
      {call && <CallPanel key={call.id} call={call} peerName={callName} peerHandle={callContact?.handle} trust={callTrust}
        onAccept={options => calls.current?.accept(options)}
        onDecline={() => calls.current?.decline()} onHangup={() => calls.current?.hangup()}
        onToggleMute={() => calls.current?.toggleMute()} onToggleCamera={() => calls.current?.toggleCamera()} />}
    </AnimatePresence>
    <aside className="inbox-pane">
      <header className="inbox-head">
        <div className="inbox-title">
          <h1 ref={node => { focusTarget.current.list = node; }} tabIndex={-1}>Messages</h1>
          <ConnectionBadge connection={connection} />
        </div>
        <Link className="icon-btn inbox-new" href="/app/contacts" aria-label="Find a contact" data-tip="Find a contact">
          <Icon name="user_plus" /></Link>
      </header>
      {status && <p role="status" className="notice notice-warning inbox-status">{status}
        <button type="button" className="btn btn-ghost btn-sm" onClick={sync}><Icon name="refresh" />Sync now</button></p>}
      <ConversationList conversations={conversations} archives={archives} peer={peer} archiveId={archiveId}
        isLoading={!snapshot.loaded}
        onNavigate={handleNavigate} onOpenArchive={handleOpenArchive} />
    </aside>
    <section className="thread-pane" aria-label={peer ? `Conversation with ${peerName}` : "Conversation"}>
      {peer && !snapshot.loaded ? <ThreadSkeleton /> : peer ? <>
        <header className="thread-header">
          <Link href="/app" className="icon-btn thread-back" aria-label="Back to conversations"><Icon name="arrow_left" /></Link>
          <Avatar name={peerName} size="lg" />
          <div className="thread-title">
            <h2 ref={node => { focusTarget.current.thread = node; }} tabIndex={-1}>{peerName}</h2>
            <p>{peerHandle && <span>@{peerHandle}</span>}
              {verified && <span className="thread-verified"><Icon name="verified" />Verified</span>}</p>
          </div>
          <div className="thread-actions">
            <button type="button" className="icon-btn" disabled={!canCall} onClick={() => startCall(false)}
              aria-label="Voice call" data-tip="Voice call"><Icon name="phone" /></button>
            <button type="button" className="icon-btn" disabled={!canCall} onClick={() => startCall(true)}
              aria-label="Video call" data-tip="Video call"><Icon name="video" /></button>
            {conversation.length > 0 && <button type="button" className="icon-btn is-danger" aria-label="Delete conversation"
              data-tip="Delete" onClick={handleDelete}><Icon name="trash" /></button>}
          </div>
        </header>
        {current?.contact && <IdentityPanel key={peer + current.contact.directory.identityKey} self={data.profile}
          contact={current.contact} onAction={handleIdentity} />}
        <Thread threadKey={peer} messages={conversation} onRetry={handleRetry} onLoadMedia={loadMedia} emptyTitle={`Say hello to ${peerName}`}
          emptyText="Messages are encrypted in this browser before they are sent. Compare safety numbers to confirm you are talking to the right person." />
        <Composer value={draft} onChange={setDraft} onSubmit={handleSend} isBusy={isSending} busyLabel="Saving…"
          file={file} onFile={mediaEnabled ? setFile : undefined}
          disabledReason={disabledReason} error={error} />
      </> : activeArchive ? <>
        <header className="thread-header">
          <button type="button" className="icon-btn thread-back" aria-label="Back to conversations" onClick={() => setArchiveId("")}>
            <Icon name="arrow_left" /></button>
          <span className="archive-icon is-lg" aria-hidden="true"><Icon name="archive" /></span>
          <div className="thread-title"><h2 ref={node => { focusTarget.current.thread = node; }} tabIndex={-1}>{activeArchive.title}</h2>
            <p>Imported archive · read only</p></div>
        </header>
        <Thread threadKey={activeArchive.id} messages={activeArchive.messages} emptyText="This archive is empty." />
      </> : <div className="thread-placeholder">
        <div className="thread-placeholder-art" aria-hidden="true">
          <span className="ph-bubble ph-in" /><span className="ph-bubble ph-out" /><span className="ph-bubble ph-in is-short" />
          <span className="brand-mark ph-mark">w</span>
        </div>
        <h2>Open a conversation</h2>
        <p>Choose a conversation, or find someone by their handle to start a new one. Press <kbd>⌘</kbd><kbd>K</kbd> to jump anywhere.</p>
        <Link className="btn btn-secondary" href="/app/contacts"><Icon name="search" />Search the directory</Link>
      </div>}
    </section>
  </div>;
}
