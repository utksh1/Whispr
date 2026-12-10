"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { io } from "socket.io-client";
import { API_ORIGIN, apiRequest } from "@/lib/whispr/api";
import { rotatePrekey } from "@/lib/whispr/device";
import { safetyNumber } from "@/lib/whispr/keys";
import { loadContact, MAX_TEXT_BYTES, queueMessage, retryMessage, sweepMailbox, syncOutbox, updateTrust, UUID } from "@/lib/whispr/messenger";
import { withAccountLock } from "@/lib/whispr/vault";

const statusLabels = {
  queued: "Queued", accepted: "Accepted by server", delivered: "Delivered", expired: "Delivery expired",
  failed: "Could not send", synced: "Synced from another device",
};
const time = value => new Date(value * 1000).toLocaleString();

function History({ messages, onRetry }) {
  if (!messages.length) return <p className="whispr-empty-thread">No messages here yet.</p>;
  return <ol className="whispr-thread" aria-label="Conversation history">{messages.map((message, index) =>
    <li key={message.id || index} className={message.direction === "out" ? "from-me" : ""}>
      <p>{message.body}</p>
      <small>{time(message.sentAt)}{statusLabels[message.status] && " · " + statusLabels[message.status]}</small>
      {onRetry && message.status === "failed" && <button className="workspace-link" onClick={() => onRetry(message.id)}>Retry message</button>}
    </li>)}</ol>;
}

function IdentityPanel({ contact, account, act }) {
  const [number, setNumber] = useState("");
  const identityKey = contact.directory.identityKey;
  const peer = contact.directory.accountId;
  useEffect(() => {
    let cancelled = false;
    safetyNumber(account, { accountId: peer, identityKey }).then(value => { if (!cancelled) setNumber(value); });
    return () => { cancelled = true; };
  }, [account, peer, identityKey]);
  return <details className="whispr-identity" open={contact.changed || undefined}>
    <summary>{contact.changed ? "Identity changed — sending blocked" : contact.pin.verified ? "Identity verified" : "Verify contact identity"}</summary>
    <p>Compare this safety number with your contact through a channel you already trust.</p>
    <output className="whispr-code" aria-label="Safety number">{number}</output>
    {contact.changed ? <button className="workspace-link" onClick={() => act("accept")}>Accept the new identity</button>
      : !contact.pin.verified && <button className="workspace-link" disabled={!number} onClick={() => act("verify")}>Numbers match</button>}
  </details>;
}

export function Messenger({ data, refresh, state }) {
  const { vault, local } = state;
  const account = data.account.id;
  const query = useSearchParams();
  const requested = query.get("peer") || "";
  const peer = UUID.test(requested) && requested !== account ? requested : null;
  const router = useRouter();
  const [snapshot, setSnapshot] = useState({ messages: [], contacts: [], archives: [] });
  const [selection, setSelection] = useState(null);
  const [drafts, setDrafts] = useState({});
  const draft = drafts[peer] || "";
  const setDraft = value => setDrafts(previous => ({ ...previous, [peer]: value }));
  const [archive, setArchive] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const [messages, contacts, archives] = await Promise.all([
      vault.list("message"), vault.list("contact"), vault.list("archive"),
    ]);
    setSnapshot({ messages: messages.sort((a, b) => a.sentAt - b.sentAt), contacts, archives });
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
        const skipped = await sweepMailbox(vault, account, local, keys);
        await syncOutbox(vault, account, local, keys);
        setStatus(skipped ? "Some messages could not be verified. They remain in the mailbox." : "");
      });
    } catch (error) {
      if (error.status === 401 || error.status === 403) await refresh();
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
    const socket = io(API_ORIGIN, { transports: ["websocket"], withCredentials: true });
    for (const event of ["connect", "mailbox", "receipt"]) socket.on(event, sweep);
    socket.on("revoked", () => refresh());
    window.addEventListener("online", sweep);
    const timer = setInterval(sweep, 60000);
    sweep();
    return () => {
      stopped = true;
      socket.disconnect();
      clearInterval(timer);
      window.removeEventListener("online", sweep);
    };
  }, [refresh, sync]);

  useEffect(() => {
    if (!peer) return;
    let cancelled = false;
    inSession(() => loadContact(vault, peer)).then(contact => {
      if (!cancelled) setSelection({ peer, contact });
    }).catch(() => { if (!cancelled) setSelection({ peer, error: true }); });
    return () => { cancelled = true; };
  }, [inSession, peer, vault]);

  const conversation = peer ? snapshot.messages.filter(message => message.peer === peer) : [];
  const current = selection?.peer === peer ? selection : null;
  const people = [...new Set(snapshot.messages.map(message => message.peer))].map(id =>
    snapshot.contacts.find(contact => contact.accountId === id) || { accountId: id, displayName: "Contact" });
  const archived = snapshot.archives.flatMap(item => item.conversations.map((itemConversation, index) =>
    ({ ...itemConversation, id: item.id + ":" + index })));
  const activeArchive = archived.find(item => item.id === archive);

  async function send(event) {
    event.preventDefault();
    if (!peer || !current?.contact || current.contact.changed || busy) return;
    setBusy(true);
    setError("");
    try {
      await withAccountLock(account, () => queueMessage(vault, local, peer, draft, current.contact.pin));
      setDraft("");
      await reload();
      await sync();
    } catch (error) {
      setError(error.message === "identity_changed" ? "This contact’s identity changed. Reopen the conversation and check its safety number."
        : "The message could not be queued. Check the connection and message length.");
    } finally { setBusy(false); }
  }

  async function retry(id) {
    setError("");
    try {
      await inSession(() => retryMessage(vault, local, id));
      await sync();
    } catch { setError("Could not retry this message. If the contact’s identity changed, verify it before composing a new message."); }
  }

  async function updateIdentity(action) {
    try {
      await inSession(async () => {
        await updateTrust(vault, peer, current.contact.directory, action);
        setSelection({ peer, contact: await loadContact(vault, peer) });
      });
      await sync();
    } catch { setError("Could not update identity. Check the current safety number and try again."); }
  }

  return <>
    <div className="whispr-inbox-header"><div><h1>Messages</h1><p className="workspace-lede">Conversations saved on this browser.</p></div>
      <Link className="workspace-link" href="/app/contacts">Find a contact ↗</Link>
    </div>
    {status && <p role="status" className="workspace-note">{status} <button className="workspace-link" onClick={sync}>Sync now</button></p>}
    <div className="whispr-inbox">
      <nav aria-label="Conversations" className="whispr-conversations">
        <h2>Conversations</h2>
        {!people.length && <p>No conversations yet.</p>}
        {people.map(person => <Link key={person.accountId} href={"/app?peer=" + person.accountId}
          aria-current={peer === person.accountId ? "page" : undefined}
          onClick={event => {
            if (busy) { event.preventDefault(); return; }
            setArchive(""); setError("");
          }}>{person.displayName}</Link>)}
        {!!archived.length && <h2>Imported archives</h2>}
        {archived.map(item => <button key={item.id} aria-pressed={!peer && archive === item.id} onClick={() => {
          if (busy) return;
          setArchive(item.id); setError(""); router.replace("/app");
        }}>{item.title}</button>)}
      </nav>
      <section className="whispr-conversation">
        {peer ? <>
          <h2>{current?.contact?.pin.displayName || snapshot.contacts.find(contact => contact.accountId === peer)?.displayName || "Conversation"}</h2>
          {current?.contact && <IdentityPanel key={peer + current.contact.directory.identityKey} account={data.profile} contact={current.contact} act={updateIdentity} />}
          {current?.error && <p role="status">Could not load current contact keys. Saved messages are still available.</p>}
          <History messages={conversation} onRetry={retry} />
          <form className="auth-form whispr-composer" onSubmit={send}>
            <label>Message<textarea value={draft} onChange={event => setDraft(event.target.value)} maxLength={MAX_TEXT_BYTES} rows={2} /></label>
            <button className="auth-submit" disabled={busy || !draft.trim() || !current?.contact || current.contact.changed}>{busy ? "Sending…" : "Send message"}</button>
            {error && <p role="alert" className="auth-error">{error}</p>}
          </form>
        </> : activeArchive ? <><h2>{activeArchive.title}</h2><p>Imported archive · read only</p><History messages={activeArchive.messages} /></>
          : <div className="whispr-empty-thread"><h2>Open a conversation</h2><p>Select an existing conversation or find someone by their handle.</p></div>}
      </section>
    </div>
  </>;
}
