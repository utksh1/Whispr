"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { PageSkeleton } from "@/components/ui/Skeleton";
import { finishOnboarding, isNewIdentity, pendingOnboarding } from "@/lib/whispr/onboarding";
import { notificationState, setNotifications } from "@/lib/whispr/preferences";
import { createRecovery, downloadRecovery } from "@/lib/whispr/recovery";
import { SetupSteps } from "./SetupSteps";

const PRINCIPLES = [
  { icon: "lock", title: "Locked before it leaves", text: "Messages, photos and calls are encrypted in this browser. The server passes on ciphertext it cannot read." },
  { icon: "devices", title: "Your history lives with you", text: "Conversations are kept on your devices. The server deletes each message once your devices have it." },
  { icon: "verified", title: "Check who you’re talking to", text: "Compare safety numbers with a contact once, and Whispr warns you if their keys ever change." },
];

const ALERT_TEXT = {
  on: "Alerts are on. They name the sender, never the message.",
  blocked: "This browser blocks alerts for Whispr. You can allow them in the browser’s site settings.",
  unsupported: "This browser cannot show alerts.",
};

function Step({ done, title, children }) {
  return <li className={`welcome-step${done ? " is-done" : ""}`}>
    <span className="welcome-step-mark" aria-hidden="true">{done && <Icon name="check" />}</span>
    <div className="welcome-step-body"><h3>{title}{done && <span className="sr-only"> (done)</span>}</h3>{children}</div>
  </li>;
}

/** Creates a recovery file and key, and records when the file is saved (as Security does). */
function RecoveryStep({ account, state, saved, onSaved }) {
  const [backup, setBackup] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  async function create() {
    setError("");
    try {
      setBackup(await createRecovery(account, state.local));
    } catch {
      setError("Could not create a recovery file. Try again, or later from Security.");
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(backup.secret);
      setCopied(true);
    } catch {
      setError("Could not copy. Select the key and copy it by hand.");
    }
  }

  function save() {
    downloadRecovery(backup.file);
    state.vault.put("meta", "recovery", { savedAt: Date.now() }).then(onSaved,
      () => setError("The file downloaded, but this browser could not record that it was saved."));
  }

  return <Step done={saved} title="Save your recovery file">
    <p>This browser holds the only copy of your account’s identity key. If you lose it, a recovery file and its key
      restore your identity on a new device. Keep the key somewhere separate from the file, like a password manager.</p>
    {!backup && !saved && <button type="button" className="btn btn-secondary" onClick={create}><Icon name="key" />Create recovery file</button>}
    {backup && !saved && <div className="recovery-key">
      <label className="field" htmlFor="welcome-recovery-key">Recovery key</label>
      <div className="recovery-key-row">
        <input id="welcome-recovery-key" className="input mono" readOnly value={backup.secret} spellCheck={false}
          onFocus={event => event.currentTarget.select()} />
        <button type="button" className="btn btn-secondary" onClick={copy}><Icon name={copied ? "check" : "copy"} />{copied ? "Copied" : "Copy key"}</button>
      </div>
      <div className="form-actions"><button type="button" className="btn btn-primary" onClick={save}><Icon name="download" />Download recovery file</button></div>
    </div>}
    {saved && <p className="muted">Saved. You can make a new one any time in Security.</p>}
    {error && <p role="alert" className="notice notice-danger"><Icon name="alert" />{error}</p>}
  </Step>;
}

function AlertsStep() {
  const [alerts, setAlerts] = useState(() => notificationState());
  const [busy, setBusy] = useState(false);
  async function enable() {
    setBusy(true);
    try {
      setAlerts((await setNotifications(true)).state);
    } finally {
      setBusy(false);
    }
  }
  return <Step done={alerts === "on"} title="Know when a message arrives">
    <p>{ALERT_TEXT[alerts] ?? "Get an alert when a message or call comes in while Whispr is in the background."}</p>
    {alerts === "off" && <button type="button" className="btn btn-secondary" disabled={busy} onClick={enable}>
      <Icon name="bell" />{busy ? "Asking the browser…" : "Turn on alerts"}</button>}
  </Step>;
}

/** The first-run welcome: what makes Whispr different, then a short checklist. */
export function Welcome({ data, state, mode, onDone }) {
  const [recoverySaved, setRecoverySaved] = useState(false);
  const newIdentity = isNewIdentity(mode);
  const name = data.profile.displayName;

  useEffect(() => {
    let active = true;
    state.vault.get("meta", "recovery").then(record => { if (active && record) setRecoverySaved(true); }, () => {});
    return () => { active = false; };
  }, [state.vault]);

  const lede = newIdentity ? "A few things work differently here. They are what keep your conversations yours."
    : mode === "pair" ? "This browser is paired. Messages from now on arrive here too, and any history copy from your other device appears on the next sync."
      : "Your identity is restored on this browser. Conversations from your old devices stay on those devices; new ones arrive here.";

  return <section className="welcome" aria-labelledby="welcome-title">
    {newIdentity ? <SetupSteps current={3} /> : <p className="eyebrow"><span className="eyebrow-dot" aria-hidden="true" />This browser is ready</p>}
    <h1 id="welcome-title" className="setup-title">{newIdentity ? `Welcome to Whispr, ${name}.` : `You’re all set, ${name}.`}</h1>
    <p className="lede">{lede}</p>

    {newIdentity && <ul className="welcome-principles">
      {PRINCIPLES.map(item => <li key={item.title}>
        <span className="feature-icon" aria-hidden="true"><Icon name={item.icon} /></span>
        <h2>{item.title}</h2><p>{item.text}</p>
      </li>)}
    </ul>}

    <h2 className="welcome-subtitle">{newIdentity ? "Before you start" : "One more thing"}</h2>
    <ol className="welcome-steps">
      {newIdentity && <RecoveryStep account={data.account.id} state={state} saved={recoverySaved} onSaved={() => setRecoverySaved(true)} />}
      <AlertsStep />
      {newIdentity && <Step title="Use Whispr on your phone or another computer">
        <p>Sign in there, choose “Pair with another device”, and approve it from Security here. Your history can be copied across.</p>
      </Step>}
    </ol>

    <div className="form-actions welcome-actions">
      <button type="button" className="btn btn-primary btn-lg" onClick={() => onDone()}>Start messaging<Icon name="arrow_right" className="btn-arrow" /></button>
      {newIdentity && <Link className="btn btn-ghost btn-lg" href="/app/contacts" onClick={() => onDone({ navigate: true })}>
        Find someone to talk to</Link>}
    </div>
    {newIdentity && !recoverySaved && <p className="muted welcome-later">You can save a recovery file later from Security.</p>}
  </section>;
}

/** Shows the welcome once on a newly set-up browser, then `children` (the messenger). */
export function OnboardingGate({ data, state, children, fallback = <PageSkeleton label="Loading" /> }) {
  const [pending, setPending] = useState(undefined);

  useEffect(() => {
    let active = true;
    pendingOnboarding(state.vault).then(result => { if (active) setPending(result); }, () => { if (active) setPending(null); });
    return () => { active = false; };
  }, [state.vault]);

  async function done() {
    await finishOnboarding(state.vault).catch(() => {});
    setPending(null);
  }

  if (pending === undefined) return fallback;
  if (pending) return <Welcome data={data} state={state} mode={pending.mode} onDone={done} />;
  return children;
}
