"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { ProfileForm } from "@/components/account/ProfileForm";
import { AccountShell } from "@/components/ui/AccountShell";
import { signOut } from "@/lib/whispr/api";
import { notificationState, setNotifications } from "@/lib/whispr/preferences";

const NOTIFICATION_HINTS = {
  unsupported: "This browser does not support notifications.",
  blocked: "Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.",
  on: "You’ll get an alert naming the sender when a message arrives while Whispr is in the background. Message text is never shown in alerts.",
  off: "Get an alert naming the sender when a message arrives while Whispr is in the background.",
};

// Browser permission has no change event we can rely on; the setting is read once and updated on toggle.
const subscribeNever = () => () => {};

function NotificationSetting() {
  const stored = useSyncExternalStore(subscribeNever, notificationState, () => "off");
  const [override, setOverride] = useState(null);
  const [isBusy, setIsBusy] = useState(false);
  const state = override ?? stored;

  async function handleChange(event) {
    setIsBusy(true);
    try { setOverride(await setNotifications(event.target.checked)); }
    finally { setIsBusy(false); }
  }

  return <div className="setting-row">
    <div><h3><label htmlFor="notify-toggle">Message alerts</label></h3><p id="notify-hint">{NOTIFICATION_HINTS[state]}</p></div>
    <input id="notify-toggle" type="checkbox" role="switch" className="switch" checked={state === "on"}
      disabled={isBusy || state === "unsupported"} aria-describedby="notify-hint" onChange={handleChange} />
  </div>;
}

function SessionSetting() {
  const [error, setError] = useState("");
  async function handleSignOut() {
    setError("");
    try { await signOut(); window.location.replace("/app"); }
    catch { setError("Could not sign out. Check your connection and try again."); }
  }
  return <div className="setting-row">
    <div><h3>Sign out</h3><p>Ends this session. Keys and history stay on this browser so you can sign back in.</p>
      {error && <p role="alert" className="auth-error">{error}</p>}</div>
    <button type="button" className="button-secondary" onClick={handleSignOut}>Sign out</button>
  </div>;
}

const DEVICE_STATUS = { active: "Active", pending: "Waiting for approval", revoked: "Revoked", expired: "Expired" };

export default function SettingsPage() {
  return <AccountShell>{(data, refresh) => <>
    <p className="workspace-kicker">YOUR SPACE / SETTINGS</p>
    <h1>Settings</h1>
    <p className="workspace-lede">Your profile, this browser and your session.</p>

    <section className="page-section" aria-labelledby="profile-heading">
      <h2 id="profile-heading">Profile</h2>
      {data.profile ? <ProfileForm profile={data.profile} onSaved={refresh} submitLabel="Save changes" />
        : <p className="section-empty">You have not set up a profile yet. <Link href="/app">Set up your profile ↗</Link></p>}
    </section>

    <section className="page-section" aria-labelledby="browser-heading">
      <h2 id="browser-heading">This browser</h2>
      <div className="setting-row">
        <div><h3>Device status</h3>
          <p>{data.device ? DEVICE_STATUS[data.device.status] || data.device.status : "Not set up"}. Devices, recovery and archive import are managed in Security.</p></div>
        <Link className="button-secondary" href="/app/security">Open Security</Link>
      </div>
      <NotificationSetting />
    </section>

    <section className="page-section" aria-labelledby="session-heading">
      <h2 id="session-heading">Session</h2>
      <SessionSetting />
    </section>
  </>}</AccountShell>;
}
