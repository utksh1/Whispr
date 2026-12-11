"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";

const GROUPS = 12;
const PLACEHOLDER = Array(GROUPS).fill("·····");

/** Two throwaway identities, plus a third key standing in for one someone swapped in on the way. */
async function makeIdentities() {
  const { exportSpki, generateSigningKeyPair } = await import("@/lib/whispr/keys");
  const keys = await Promise.all([0, 1, 2].map(() => generateSigningKeyPair().then(pair => exportSpki(pair.publicKey))));
  return { you: { accountId: "you", identityKey: keys[0] }, them: { accountId: "them", identityKey: keys[1] }, swapped: keys[2] };
}

/** Each side computes the number from the keys it holds; a swapped key only changes what you hold. */
async function compute(identities, isSwapped) {
  const { safetyNumber } = await import("@/lib/whispr/keys");
  const seenByYou = isSwapped ? { ...identities.them, identityKey: identities.swapped } : identities.them;
  const [yours, theirs] = await Promise.all([safetyNumber(identities.you, seenByYou), safetyNumber(identities.them, identities.you)]);
  return { yours: yours.split(" "), theirs: theirs.split(" ") };
}

function SafetyScreen({ label, groups, other }) {
  return <figure className="safety-demo-screen">
    <figcaption>{label}</figcaption>
    <output className="safety-number" aria-label={`Safety number on ${label.toLowerCase()}`}>
      {groups.map((group, index) => <span key={index} className={other && other[index] !== group ? "is-diff" : undefined}>{group}</span>)}
    </output>
  </figure>;
}

/** Safety numbers computed with Whispr’s own function, from keys made in this tab. */
export function SafetyDemo() {
  const identities = useRef(null);
  const [generation, setGeneration] = useState(0);
  const [isSwapped, setIsSwapped] = useState(false);
  const [numbers, setNumbers] = useState(null);
  const [failure, setFailure] = useState(false);
  const latestRun = useRef(0);

  // Only the newest run may show its numbers, so results from replaced keys never flash back.
  const refresh = useEffectEvent(async () => {
    const run = ++latestRun.current;
    try {
      identities.current ??= await makeIdentities();
      const next = await compute(identities.current, isSwapped);
      if (run !== latestRun.current) return;
      setNumbers(next);
      setFailure(false);
    } catch {
      if (run === latestRun.current) setFailure(true);
    }
  });

  useEffect(() => { refresh(); }, [generation, isSwapped]);

  function newKeys() {
    identities.current = null;
    setNumbers(null);
    setGeneration(value => value + 1);
  }

  if (failure) return <p className="notice notice-warning" role="status"><Icon name="alert" />This browser could not make keys for the demo.
    <button type="button" className="btn btn-ghost btn-sm" onClick={newKeys}><Icon name="refresh" />Try again</button></p>;
  const match = numbers && numbers.yours.join() === numbers.theirs.join();
  const status = !numbers ? "Computing…" : match ? "Numbers match: the keys are the ones you expect" : "Numbers differ: a key was swapped";
  return <div className="safety-demo">
    <div className="safety-demo-screens">
      <SafetyScreen label="Your screen" groups={numbers?.yours ?? PLACEHOLDER} />
      <SafetyScreen label="Their screen" groups={numbers?.theirs ?? PLACEHOLDER} other={numbers?.yours} />
    </div>
    <div className="safety-demo-foot">
      <p className={`chip chip-dot ${match ? "chip-success" : numbers ? "chip-danger" : ""}`} role="status">{status}</p>
      <div className="seal-actions">
        <label className="check"><input type="checkbox" checked={isSwapped} onChange={event => setIsSwapped(event.target.checked)} />
          Swap their key in transit</label>
        <button type="button" className="btn btn-ghost btn-sm" onClick={newKeys}><Icon name="refresh" />New keys</button>
      </div>
    </div>
  </div>;
}
