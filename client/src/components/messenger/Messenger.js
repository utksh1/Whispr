"use client";

import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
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
import { loadAttachment, prepareMedia, uploadAttachment } from "@/lib/whispr/media";
import { enablePush } from "@/lib/whispr/push";
import { withAccountLock } from "@/lib/whispr/vault";
import { Avatar } from "./Avatar";
import { CallPanel } from "./CallPanel";
import { Composer } from "./Composer";
import { ConversationList } from "./ConversationList";
import { IdentityPanel } from "./IdentityPanel";
import { Thread } from "./Thread";

const RESWEEP_MS = 60000;
/**
 * Hosts without a long-lived server (serverless) have no socket hints; then the page polls instead:
 * messages and calls every few seconds while visible, less often in a background tab.
 */
const REALTIME = process.env.NEXT_PUBLIC_WHISPR_REALTIME !== "off";
const POLL_VISIBLE_MS = 4000;
const POLL_HIDDEN_MS = 20000;
const CONTACT_RETRY_MS = 5000;
const EMPTY = { messages: [], contacts: [], archives: [], reads: [] };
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

const KEEPS_METADATA = "This file is sent as it is. Photos and videos in this format can include where and when they " +
  "were taken. Send it anyway?";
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
  return <span className={`connection-badge is-${connection}`} role="status">
    <span aria-hidden="true" />{CONNECTION_TEXT[connection]}
  </span>;
}

export function Messenger({ data, refresh, state }) {
  const { vault, local } = state;
  const account = data.account.id;
  const query = useSearchParams();
  const requested = query.get("peer") || "";
  const peer = UUID.test(requested) && requested !== account ? requested : null;
  const router = useRouter();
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
  const [sendingLabel, setSendingLabel] = useState("Sending…");
  const [files, setFiles] = useState({});
  const [mediaEnabled, setMediaEnabled] = useState(false);
  const [call, setCall] = useState(null);
  const [callsReady, setCallsReady] = useState(false);
  const calls = useRef(null);
  const contactsRef = useRef([]);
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
      const nameOf = id => contacts.find(contact => contact.accountId === id)?.displayName || "a contact";
      // Messages copied from another device are old news there; they raise no alert here.
      notifyNewMessages(incoming.filter(message => !message.imported && !seenIncoming.current.has(message.id))
        .map(message => nameOf(message.peer)));
    }
    seenIncoming.current = new Set(incoming.map(message => message.id));
    contactsRef.current = contacts;
    setSnapshot({ messages: sorted, contacts, archives, reads });
  }, [vault]);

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
      const tick = () => {
        if (stopped) return;
        sweep();
        pollCalls();
        timer = setTimeout(tick, document.visibilityState === "visible" ? POLL_VISIBLE_MS : POLL_HIDDEN_MS);
      };
      timer = setTimeout(tick, POLL_VISIBLE_MS);
    }
    window.addEventListener("online", sweep);
    sweep();
    return () => {
      stopped = true;
      socket?.disconnect();
      clearInterval(timer);
      clearTimeout(timer);
      window.removeEventListener("online", sweep);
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

  const conversation = useMemo(() => (peer ? snapshot.messages.filter(message => message.peer === peer) : []),
    [peer, snapshot.messages]);
  const latestIncoming = useMemo(() => latestIncomingAt(conversation), [conversation]);
  const readAt = snapshot.reads.find(read => read.peer === peer)?.at ?? 0;

  useEffect(() => {
    if (!peer || !visible || latestIncoming <= readAt) return;
    withAccountLock(account, () => markRead(vault, peer, latestIncoming)).then(() => setSnapshot(previous => ({
      ...previous, reads: [...previous.reads.filter(read => read.peer !== peer), { peer, at: latestIncoming }],
    }))).catch(() => setStatus("Could not update read status on this device."));
  }, [account, peer, visible, latestIncoming, readAt, vault]);

  const conversations = useMemo(() => summarizeConversations(snapshot.messages, snapshot.contacts, snapshot.reads),
    [snapshot]);
  const archives = useMemo(() => snapshot.archives.flatMap(item => item.conversations.map((archived, index) =>
    ({ ...archived, id: item.id + ":" + index }))), [snapshot.archives]);
  useUnreadTitle(conversations.reduce((total, item) => total + item.unread, 0));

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
    if (!peer || !current?.contact || current.contact.changed || isSending) return;
    const text = draft;
    const sending = file;
    setIsSending(true);
    setError("");
    let attachment;
    if (sending) {
      // Upload first: the message carries the file's ID and key, so it can only be queued afterwards.
      setSendingLabel("Encrypting…");
      try {
        const prepared = await prepareMedia(sending);
        // A deliberate, blocking privacy check before anything leaves the browser.
        if (prepared.keepsMetadata && !window.confirm(KEEPS_METADATA)) {
          setIsSending(false);
          setSendingLabel("Sending…");
          return;
        }
        attachment = await uploadAttachment(vault, prepared);
      } catch (uploadError) {
        setError(UPLOAD_ERRORS[uploadError.message] ?? "The file could not be uploaded. Check your connection and try again.");
        setIsSending(false);
        setSendingLabel("Sending…");
        return;
      }
      setSendingLabel("Sending…");
    }
    try {
      await withAccountLock(account, () => queueMessage(vault, local, peer, text, current.contact.pin, attachment));
    } catch (sendError) {
      setError(sendError.message === "identity_changed" ? "This contact’s identity changed. Check its safety number before sending."
        : "The message could not be queued. Check the message length and try again.");
      setIsSending(false);
      return;
    }
    // Keep anything typed or attached while the upload and queue write ran.
    setDrafts(previous => (previous[peer] === text ? { ...previous, [peer]: "" } : previous));
    setFiles(previous => (previous[peer] === sending ? { ...previous, [peer]: null } : previous));
    setIsSending(false);
    await reload().catch(() => setStatus("Could not read local history."));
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
    if (!window.confirm(`Delete your conversation with ${peerName} from this browser? Other devices keep their copies.${warning}`)) return;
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

  return <div className="messenger" data-view={view}>
    {call && <CallPanel key={call.id} call={call} peerName={callName} peerHandle={callContact?.handle} trust={callTrust}
      onAccept={options => calls.current?.accept(options)}
      onDecline={() => calls.current?.decline()} onHangup={() => calls.current?.hangup()}
      onToggleMute={() => calls.current?.toggleMute()} onToggleCamera={() => calls.current?.toggleCamera()} />}
    <div className="whispr-inbox-header">
      <div><h1 ref={node => { focusTarget.current.list = node; }} tabIndex={-1}>Messages</h1><ConnectionBadge connection={connection} /></div>
      <Link className="workspace-link" href="/app/contacts">Find a contact ↗</Link>
    </div>
    {status && <p role="status" className="sync-status">{status} <button type="button" className="workspace-link" onClick={sync}>Sync now</button></p>}
    <div className="whispr-inbox">
      <ConversationList conversations={conversations} archives={archives} peer={peer} archiveId={archiveId}
        onNavigate={handleNavigate} onOpenArchive={handleOpenArchive} />
      <section className="whispr-conversation" aria-label={peer ? `Conversation with ${peerName}` : "Conversation"}>
        {peer ? <>
          <header className="thread-header">
            <Link href="/app" className="thread-back" aria-label="Back to conversations">←</Link>
            <Avatar name={peerName} size="lg" />
            <div className="thread-title"><h2 ref={node => { focusTarget.current.thread = node; }} tabIndex={-1}>{peerName}</h2>
              {peerHandle && <p>@{peerHandle}</p>}</div>
            <button type="button" className="thread-action" disabled={!canCall} onClick={() => startCall(false)}>Voice call</button>
            <button type="button" className="thread-action" disabled={!canCall} onClick={() => startCall(true)}>Video call</button>
            {conversation.length > 0 && <button type="button" className="thread-action" aria-label="Delete conversation" onClick={handleDelete}>
              Delete<span className="thread-action-long"> conversation</span>
            </button>}
          </header>
          {current?.contact && <IdentityPanel key={peer + current.contact.directory.identityKey} self={data.profile}
            contact={current.contact} onAction={handleIdentity} />}
          <Thread threadKey={peer} messages={conversation} onRetry={handleRetry} onLoadMedia={loadMedia} emptyTitle={`Say hello to ${peerName}`}
            emptyText="Messages are encrypted in this browser before they are sent. Compare safety numbers to confirm you are talking to the right person." />
          <Composer value={draft} onChange={setDraft} onSubmit={handleSend} isBusy={isSending} busyLabel={sendingLabel}
            file={file} onFile={mediaEnabled ? setFile : undefined}
            disabledReason={disabledReason} error={error} />
        </> : activeArchive ? <>
          <header className="thread-header">
            <button type="button" className="thread-back" aria-label="Back to conversations" onClick={() => setArchiveId("")}>←</button>
            <div className="thread-title"><h2 ref={node => { focusTarget.current.thread = node; }} tabIndex={-1}>{activeArchive.title}</h2>
              <p>Imported archive · read only</p></div>
          </header>
          <Thread threadKey={activeArchive.id} messages={activeArchive.messages} emptyText="This archive is empty." />
        </> : <div className="thread-empty thread-placeholder">
          <h2>Open a conversation</h2>
          <p>Choose a conversation, or find someone by their handle to start a new one.</p>
          <Link className="workspace-link" href="/app/contacts">Search the directory ↗</Link>
        </div>}
      </section>
    </div>
  </div>;
}
