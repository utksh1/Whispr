"use client";

import { Suspense } from "react";
import { ProfileForm } from "@/components/account/ProfileForm";
import { Messenger } from "@/components/messenger/Messenger";
import { SetupSteps } from "@/components/onboarding/SetupSteps";
import { OnboardingGate } from "@/components/onboarding/Welcome";
import { AccountShell } from "@/components/ui/AccountShell";
import { DeviceGate } from "@/components/ui/DeviceGate";
import { LoadingScreen } from "@/components/ui/LoadingScreen";
import { MessengerSkeleton } from "@/components/ui/Skeleton";
import { startGoogleSignIn } from "@/lib/whispr/api";
import { useAccount } from "@/lib/whispr/use-account";

function ProfileSetup({ refresh }) {
  return <>
    <SetupSteps current={1} />
    <h1>Make it yours.</h1>
    <p className="workspace-lede">Choose how you appear in the Whispr directory. People find you by your handle.</p>
    <ProfileForm onSaved={refresh} />
  </>;
}

function SignedIn() {
  return <AccountShell wide fallback={<MessengerSkeleton />}>{(data, refresh) => !data.profile ? <ProfileSetup refresh={refresh} /> :
    <DeviceGate key={data.account.id + (data.device?.id || "")} data={data} refresh={refresh}
      fallback={<MessengerSkeleton label="Opening this browser’s keys" />}>
      {state => <OnboardingGate data={data} state={state} fallback={<MessengerSkeleton />}>
        <Suspense fallback={<MessengerSkeleton />}>
          <Messenger data={data} refresh={refresh} state={state} />
        </Suspense>
      </OnboardingGate>}
    </DeviceGate>
  }</AccountShell>;
}

export default function AppPage() {
  const { status, refresh } = useAccount();
  if (status === "ready") return <SignedIn />;
  if (status === "loading") return <LoadingScreen />;
  return <main className="auth-page"><div className="auth-shell">
    <header className="auth-header"><a href="/app" className="auth-brand"><span className="brand-mark" aria-hidden="true">w</span> whispr<span className="brand-dot">.</span></a><span className="auth-header-note">A little more room to talk.</span></header>
    <div className="auth-layout"><div className="auth-intro"><p className="auth-eyebrow"><span /> A quieter kind of connection</p><h1>Make space for <em>conversation.</em></h1><p className="auth-description">An open-source messaging project, built with privacy in mind.</p><div className="auth-art" aria-hidden="true"><div className="art-orbit art-orbit-one" /><div className="art-orbit art-orbit-two" /><div className="art-message art-message-one"><span /><span /><span /></div><div className="art-message art-message-two"><span /><span /></div><div className="art-caption">A LITTLE PRIVACY GOES A LONG WAY <span>↗</span></div></div><p className="auth-footnote">Built in the open <span> / </span> Still in development</p></div>
      <div className="auth-panel"><div className="auth-panel-top"><span>YOUR SPACE</span><span>01 — 02</span></div><h2>Welcome in.</h2><p className="auth-panel-description">Sign in with Google to set up your Whispr account.</p>
        {status === "error" ? <div className="auth-form" style={{ marginTop: 28 }}><p role="alert" className="auth-error">Whispr couldn’t reach the API. Check its configuration and connection.</p><button className="auth-google" onClick={() => refresh()}>Try again</button></div> : <button className="auth-submit auth-signin" onClick={startGoogleSignIn}>Continue with Google <span aria-hidden="true">↗</span></button>}
        <p className="auth-disclosure">Whispr is under active development and is not production-ready.</p>
      </div></div></div></main>;
}
