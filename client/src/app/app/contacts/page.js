"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/messenger/Avatar";
import { AccountShell } from "@/components/ui/AccountShell";
import { RequireActiveDevice } from "@/components/ui/DeviceGate";
import { Icon } from "@/components/ui/Icon";
import { EmptyState, PageHeader, PageSection } from "@/components/ui/Page";
import { ListSkeleton } from "@/components/ui/Skeleton";
import { apiRequest } from "@/lib/whispr/api";

const SEARCH_DELAY_MS = 250;
const HANDLE_QUERY = /^[a-z0-9_-]{1,32}$/;

function PersonRow({ person, children }) {
  return <li className="row person-row">
    <Avatar name={person.displayName} />
    <div className="row-main">
      <p className="row-title">{person.displayName}</p>
      <p className="muted mono">@{person.handle}</p>
    </div>
    {children}
  </li>;
}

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

  if (error) return <p role="alert" className="notice notice-danger"><Icon name="alert" />{error}</p>;
  if (!contacts) return <ListSkeleton label="Loading saved contacts" />;
  if (!contacts.length) return <p className="muted">People you message are saved here, on this browser.</p>;
  return <ul className="row-list">{contacts.map(contact => <PersonRow key={contact.accountId} person={contact}>
    <span className={`chip${contact.verified ? " chip-success" : ""}`}>
      {contact.verified && <Icon name="verified" />}{contact.verified ? "Verified" : "Not verified"}</span>
    <Link className="btn btn-secondary btn-sm" href={"/app?peer=" + contact.accountId}>
      Open chat<span className="sr-only"> with {contact.displayName}</span></Link>
  </PersonRow>)}</ul>;
}

function directoryMessage(term, valid, state) {
  if (!term) return "Enter the start of a handle, for example “sam”.";
  if (!valid) return "Handles only contain letters, numbers, underscores and hyphens.";
  if (state.status === "idle") return "Searching…";
  if (state.status === "error") return "Could not search the directory. Check your connection.";
  return state.results.length ? "" : `No accounts start with “${term}”.`;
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

  const message = directoryMessage(term, valid, state);
  return <div className="directory">
    <label className="sr-only" htmlFor="contact-search">Search by handle</label>
    <div className="input-affix directory-input">
      <span aria-hidden="true"><Icon name="search" /></span>
      <input id="contact-search" className="input" type="search" value={query} placeholder="Search by handle" maxLength={32}
        autoComplete="off" spellCheck={false} autoFocus
        onChange={event => { setQuery(event.target.value); setState({ status: "idle", results: [] }); }} />
    </div>
    <div role="status" className="directory-results">
      {message ? <p className="muted">{message}</p> : <ul className="row-list">{state.results.map(person => <PersonRow key={person.accountId} person={person}>
        <Link className="btn btn-primary btn-sm" href={"/app?peer=" + person.accountId}>
          <Icon name="chat" />Message <span className="sr-only">{person.displayName}</span></Link>
      </PersonRow>)}</ul>}
    </div>
  </div>;
}

export default function ContactsPage() {
  return <AccountShell>{(data, refresh) => <>
    <PageHeader eyebrow="Contacts" title="Find your" accent="people."
      lede="Search the directory by handle, or reopen a conversation with someone already saved on this browser." />
    <RequireActiveDevice data={data} refresh={refresh}>{state => <>
      <PageSection id="directory-heading" title="Directory"
        description="Search matches the start of a handle. Email addresses are never searchable.">
        <Directory />
      </PageSection>
      <PageSection id="saved-heading" title="Saved on this browser">
        <SavedContacts vault={state.vault} />
      </PageSection>
    </>}</RequireActiveDevice>
  </>}</AccountShell>;
}
