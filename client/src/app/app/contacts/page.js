"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AccountShell } from "@/components/ui/AccountShell";
import { apiRequest } from "@/lib/whispr/api";

function Directory({ device }) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState({ status: "idle", results: [] });
  useEffect(() => {
    if (device?.status !== "active" || !query.trim()) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      apiRequest(`/v1/directory?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal })
        .then(data => setState({ status: "ready", results: data.results }))
        .catch(() => { if (!controller.signal.aborted) setState({ status: "error", results: [] }); });
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [query, device?.status]);
  if (device?.status !== "active") return <div className="workspace-empty"><div><h2>Device activation required</h2><p>The directory is available to active devices. Set up this browser to find contacts.</p><Link className="workspace-link" href="/app/security">Set up device ↗</Link></div></div>;
  return <div className="directory-search"><label htmlFor="contact-search">Search by handle</label><input id="contact-search" type="search" value={query} onChange={e => { setQuery(e.target.value); setState({ status: "idle", results: [] }); }} placeholder="Enter a handle" maxLength={32} />
    <div role="status" className="directory-results">{!query.trim() ? "Enter a handle to search." : state.status === "idle" ? "Searching…" : state.status === "error" ? "Could not search the directory." : state.results.length === 0 ? "No matching accounts." : state.results.map(person => <div className="directory-result" key={person.accountId}><strong>{person.displayName}</strong><span>@{person.handle}</span><Link href={"/app?peer=" + person.accountId}>Message <span className="sr-only">{person.displayName}</span></Link></div>)}</div>
  </div>;
}
export default function ContactsPage() { return <AccountShell>{data => <><p className="workspace-kicker">YOUR SPACE / DIRECTORY</p><h1>Find your people.</h1><p className="workspace-lede">Search the directory by handle.</p><Directory device={data.device} /></>}</AccountShell>; }
