"use client";

import { Suspense } from "react";
import { ProfileForm } from "@/components/account/ProfileForm";
import { SignIn } from "@/components/auth/SignIn";
import { Messenger } from "@/components/messenger/Messenger";
import { SetupSteps } from "@/components/onboarding/SetupSteps";
import { OnboardingGate } from "@/components/onboarding/Welcome";
import { AccountShell } from "@/components/ui/AccountShell";
import { DeviceGate } from "@/components/ui/DeviceGate";
import { LoadingScreen } from "@/components/ui/LoadingScreen";
import { MessengerSkeleton } from "@/components/ui/Skeleton";
import { useAccountContext } from "@/lib/whispr/account-context";

function ProfileSetup({ refresh }) {
  return <div className="setup">
    <SetupSteps current={1} />
    <h1 className="setup-title">Make it <span className="serif">yours.</span></h1>
    <p className="lede">Choose how you appear in the Whispr directory. People find you by your handle, so pick one you would share.</p>
    <ProfileForm onSaved={refresh} />
  </div>;
}

function SignedIn() {
  return <div className="stage">
    <AccountShell fallback={<MessengerSkeleton />}>{(data, refresh) => !data.profile ? <ProfileSetup refresh={refresh} /> :
      <DeviceGate key={data.account.id + (data.device?.id || "")} data={data} refresh={refresh} standalone
        fallback={<MessengerSkeleton label="Opening this browser’s keys" />}>
        {state => <OnboardingGate data={data} state={state} fallback={<MessengerSkeleton />}>
          <Suspense fallback={<MessengerSkeleton />}>
            <Messenger data={data} refresh={refresh} state={state} />
          </Suspense>
        </OnboardingGate>}
      </DeviceGate>
    }</AccountShell>
  </div>;
}

export default function AppPage() {
  const { status, refresh } = useAccountContext();
  if (status === "ready") return <SignedIn />;
  if (status === "loading") return <LoadingScreen />;
  return <SignIn status={status} onRetry={refresh} />;
}
