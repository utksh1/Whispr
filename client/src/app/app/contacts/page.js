"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/messenger/Avatar";
import { AccountShell } from "@/components/ui/AccountShell";
import { RequireActiveDevice } from "@/components/ui/DeviceGate";
import { ListSkeleton } from "@/components/ui/Skeleton";
import { apiRequest } from "@/lib/whispr/api";

const SEARCH_DELAY_MS = 250;
const HANDLE_QUERY = /^[a-z0-9_-]{1,32}$/;

function SavedContacts({ vault }) {
  const [contacts, setContacts] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    vault.list("contact")
      .then(list => { if (!cancelled) setContacts([...list].sort((a, b) => a.displayName.localeCompare(b.displayName))); })
      .catch(() => { if (!cancelled) setError("Could not read saved contacts on this browser."); });
    return () => { cancelled = true; };
  }, [vault]);

  if (error) return <p role="alert" className="auth-error">{error}</p>;
  if (!contacts) return <ListSkeleton label="Loading saved contacts" />;
  if (!contacts.length) return <p className="section-empty">People you message are saved here, on this browser.</p>;
  return <ul className="contact-list">{contacts.map(contact => <li key={contact.accountId} className="contact-row">
    <Avatar name={contact.displayName} />
    <span className="contact-name"><strong>{contact.displayName}</strong><span>@{contact.handle}</span></span>
    <span className={`trust-badge${contact.verified ? " is-verified" : ""}`}>{contact.verified ? "Verified" : "Not verified"}</span>
    <Link className="contact-open" href={"/app?peer=" + contact.accountId}>Open chat<span className="sr-only"> with {contact.displayName}</span></Link>
  </li>)}</ul>;
}

function Directory() {
  const [query, setQuery] = useState("");
  const [state, setState] = useState({ status: "idle", results: [] });
  const term = query.trim().replace(/^@/, "").toLowerCase();
  const valid = HANDLE_QUERY.test(term);

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      apiRequest(`/v1/directory?q=${encodeURIComponent(term)}`, { signal: controller.signal })
        .then(data => setState({ status: "ready", results: data.results }))
        .catch(() => { if (!controller.signal.aborted) setState({ status: "error", results: [] }); });
    }, SEARCH_DELAY_MS);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [term, valid]);

  const message = !term ? "Enter the start of a handle, for example “sam”."
    : !valid ? "Handles only contain letters, numbers, underscores and hyphens."
    : state.status === "idle" ? "Searching…"
    : state.status === "error" ? "Could not search the directory. Check your connection."
    : !state.results.length ? `No accounts start with “${term}”.` : "";

  return <div className="directory-search">
    <label htmlFor="contact-search">Search by handle</label>
    <input id="contact-search" type="search" value={query} placeholder="Enter a handle" maxLength={32}
      autoComplete="off" spellCheck={false}
      onChange={event => { setQuery(event.target.value); setState({ status: "idle", results: [] }); }} />
    <div role="status" className="directory-results">
      {message ? <p>{message}</p> : <ul className="contact-list">{state.results.map(person => <li key={person.accountId} className="contact-row">
        <Avatar name={person.displayName} />
        <span className="contact-name"><strong>{person.displayName}</strong><span>@{person.handle}</span></span>
        <Link className="contact-open" href={"/app?peer=" + person.accountId}>Message <span className="sr-only">{person.displayName}</span></Link>
      </li>)}</ul>}
    </div>
  </div>;
}

export default function ContactsPage() {
  return <AccountShell>{(data, refresh) => <>
    <p className="workspace-kicker">YOUR SPACE / CONTACTS</p>
    <h1>Find your people.</h1>
    <p className="workspace-lede">Search the directory by handle, or reopen a conversation with someone you have already saved.</p>
    <RequireActiveDevice data={data} refresh={refresh}>{state => <>
      <section className="page-section" aria-labelledby="directory-heading">
        <h2 id="directory-heading">Directory</h2>
        <Directory />
      </section>
      <section className="page-section" aria-labelledby="saved-heading">
        <h2 id="saved-heading">Saved on this browser</h2>
        <SavedContacts vault={state.vault} />
      </section>
    </>}</RequireActiveDevice>
  </>}</AccountShell>;
}
