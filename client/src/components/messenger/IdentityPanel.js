"use client";

import { useEffect, useState } from "react";
import { safetyNumber } from "@/lib/whispr/keys";

/**
 * Safety-number comparison for one contact. `contact` comes from loadContact(): when `changed` is set the
 * pinned identity no longer matches the directory and sending stays blocked until the user accepts it.
 */
export function IdentityPanel({ contact, self, onAction }) {
  const [number, setNumber] = useState("");
  const identityKey = contact.directory.identityKey;
  const peer = contact.directory.accountId;

  useEffect(() => {
    let cancelled = false;
    safetyNumber(self, { accountId: peer, identityKey }).then(value => { if (!cancelled) setNumber(value); });
    return () => { cancelled = true; };
  }, [self, peer, identityKey]);

  const state = contact.changed ? "changed" : contact.pin.verified ? "verified" : "unverified";
  const summary = { changed: "Identity changed — sending blocked", verified: "Identity verified",
    unverified: "Verify contact identity" }[state];

  return <details className={`whispr-identity is-${state}`} open={contact.changed || undefined}>
    <summary>{summary}</summary>
    {contact.changed && <p>{contact.directory.displayName}’s account identity is different from the one this browser saved.
      This happens when they reset their identity, or if someone is impersonating them. Confirm with them before accepting.</p>}
    <p>Compare this safety number with your contact in person or through a channel you already trust.</p>
    <output className="whispr-code" aria-label="Safety number">{number}</output>
    {contact.changed ? <button type="button" className="workspace-link" onClick={() => onAction("accept")}>Accept the new identity</button>
      : !contact.pin.verified && <button type="button" className="workspace-link" disabled={!number} onClick={() => onAction("verify")}>Numbers match</button>}
  </details>;
}
