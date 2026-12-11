"use client";

import { useEffect, useState } from "react";
import { safetyNumber } from "@/lib/whispr/keys";
import { Icon } from "@/components/ui/Icon";

const STATES = {
  changed: { summary: "Identity changed — sending blocked", icon: "shield_alert" },
  verified: { summary: "Identity verified", icon: "verified" },
  unverified: { summary: "Verify contact identity", icon: "shield" },
};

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
  const groups = number ? number.split(" ") : [];
  return <details className={`identity is-${state}`} open={contact.changed || undefined}>
    <summary>
      <Icon name={STATES[state].icon} />
      <span>{STATES[state].summary}</span>
      <Icon name="chevron_right" className="identity-chevron" />
    </summary>
    <div className="identity-body">
      {contact.changed && <p>{contact.directory.displayName}’s account identity is different from the one this browser saved.
        This happens when they reset their identity, or if someone is impersonating them. Confirm with them before accepting.</p>}
      <p>Compare this safety number with your contact in person or through a channel you already trust. If every group
        matches, nobody has swapped in a different key.</p>
      <output className="safety-number" aria-label="Safety number">
        {groups.length ? groups.map((group, index) => <span key={index}>{group}</span>) : <span className="muted">Calculating…</span>}
      </output>
      {contact.changed ? <button type="button" className="btn btn-primary btn-sm" onClick={() => onAction("accept")}>Accept the new identity</button>
        : !contact.pin.verified && <button type="button" className="btn btn-primary btn-sm" disabled={!number} onClick={() => onAction("verify")}>
          <Icon name="check" />Numbers match</button>}
    </div>
  </details>;
}
