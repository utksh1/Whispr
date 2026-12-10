"use client";

import { Suspense, useState } from "react";
import { DeviceGate } from "@/components/ui/DeviceGate";
import { Messenger } from "@/components/ui/Messenger";
import { AccountShell } from "@/components/ui/AccountShell";
import { apiRequest, startGoogleSignIn } from "@/lib/whispr/api";
import { useAccount } from "@/lib/whispr/use-account";

function ProfileSetup({ refresh }) {
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError("");
    try { await apiRequest("/v1/me/profile", { method: "PUT", body: { handle, displayName } }); await refresh(); }
    catch (err) { setError(err.code === "handle_taken" ? "That handle is already in use." : "Could not save your profile. Check your details and try again."); }
    finally { setBusy(false); }
  }
  return <><p className="workspace-kicker">GET STARTED / PROFILE</p><h1>Make it yours.</h1><p className="workspace-lede">Choose how you appear in the Whispr directory.</p>
    <form className="auth-panel auth-form profile-form" onSubmit={submit}>
      <label>Display name<input required minLength={1} maxLength={64} value={displayName} onChange={e => setDisplayName(e.target.value)} autoComplete="nickname" /></label>
      <label>Handle<input required minLength={3} maxLength={32} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{2,31}" value={handle} onChange={e => setHandle(e.target.value.toLowerCase())} autoComplete="username" aria-describedby="handle-hint" /></label>
      <p id="handle-hint" className="workspace-note">3–32 letters, numbers, underscores or hyphens; start with a letter or number.</p>
      {error && <p role="alert" className="auth-error">{error}</p>}
      <button className="auth-submit" disabled={busy}>{busy ? "Saving…" : "Save profile"}<span>↗</span></button>
    </form></>;
}

function SignedIn() {
  return <AccountShell>{(data, refresh) => !data.profile ? <ProfileSetup refresh={refresh} /> :
    <DeviceGate key={data.account.id + (data.device?.id || "")} data={data} refresh={refresh}>
      {state => <Suspense fallback={<p role="status">Loading messages…</p>}>
        <Messenger data={data} refresh={refresh} state={state} />
      </Suspense>}
    </DeviceGate>
  }</AccountShell>;
}

export default function AppPage() {
  const { status, refresh } = useAccount();
  if (status === "ready") return <SignedIn />;
  if (status === "loading") return <main className="auth-page"><div className="auth-shell"><p role="status">Loading Whispr…</p></div></main>;
  return <main className="auth-page"><div className="auth-shell">
    <header className="auth-header"><a href="/app" className="auth-brand"><span className="brand-mark" aria-hidden="true">w</span> whispr<span className="brand-dot">.</span></a><span className="auth-header-note">A little more room to talk.</span></header>
    <div className="auth-layout"><div className="auth-intro"><p className="auth-eyebrow"><span /> A quieter kind of connection</p><h1>Make space for <em>conversation.</em></h1><p className="auth-description">An open-source messaging project, built with privacy in mind.</p><div className="auth-art" aria-hidden="true"><div className="art-orbit art-orbit-one" /><div className="art-orbit art-orbit-two" /><div className="art-message art-message-one"><span /><span /><span /></div><div className="art-message art-message-two"><span /><span /></div><div className="art-caption">A LITTLE PRIVACY GOES A LONG WAY <span>↗</span></div></div><p className="auth-footnote">Built in the open <span> / </span> Still in development</p></div>
      <div className="auth-panel"><div className="auth-panel-top"><span>YOUR SPACE</span><span>01 — 02</span></div><h2>Welcome in.</h2><p className="auth-panel-description">Sign in with Google to set up your Whispr account.</p>
        {status === "error" ? <div className="auth-form" style={{ marginTop: 28 }}><p role="alert" className="auth-error">Whispr couldn’t reach the API. Check its configuration and connection.</p><button className="auth-google" onClick={() => refresh()}>Try again</button></div> : <button className="auth-submit auth-signin" onClick={startGoogleSignIn}>Continue with Google <span aria-hidden="true">↗</span></button>}
        <p className="auth-disclosure">Whispr is under active development and is not production-ready.</p>
      </div></div></div></main>;
}
