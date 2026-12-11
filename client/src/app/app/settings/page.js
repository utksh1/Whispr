"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ProfileForm } from "@/components/account/ProfileForm";
import { AccountShell } from "@/components/ui/AccountShell";
import { ThemeControl } from "@/components/ui/AppNavigation";
import { Icon } from "@/components/ui/Icon";
import { PageHeader, PageSection } from "@/components/ui/Page";
import { notificationState, setNotifications } from "@/lib/whispr/preferences";
import { enablePush, signOutOfBrowser } from "@/lib/whispr/push";

const NOTIFICATION_HINTS = {
  unsupported: "This browser does not support notifications.",
  blocked: "Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.",
  on: "You’ll get an alert when a message arrives. Message text is never shown in alerts.",
  off: "Get an alert when a message arrives, even when Whispr is closed. Message text is never shown in alerts.",
};

const BACKGROUND_HINTS = {
  on: "Alerts also arrive when Whispr is closed; those say only that you have new messages.",
  unsupported: "This browser can only alert you while Whispr is open in a tab.",
  unavailable: "This server has not turned on alerts for when Whispr is closed, so alerts arrive only while it is open in a tab.",
  failed: "Could not set up alerts for when Whispr is closed. Alerts still arrive while it is open in a tab; turn this off and on to try again.",
};

const DEVICE_STATUS = { active: "Active", pending: "Waiting for approval", revoked: "Revoked", expired: "Expired" };

// Browser permission has no change event we can rely on; the setting is read once and updated on toggle.
const subscribeNever = () => () => {};

function SettingRow({ title, titleFor, hint, hintId, children }) {
  return <li className="row setting-row can-wrap">
    <div className="row-main">
      <h3 className="row-title">{titleFor ? <label htmlFor={titleFor}>{title}</label> : title}</h3>
      {hint && <p id={hintId} className="muted">{hint}</p>}
    </div>
    {children}
  </li>;
}

function NotificationSetting() {
  const stored = useSyncExternalStore(subscribeNever, notificationState, () => "off");
  const [override, setOverride] = useState(null);
  const [background, setBackground] = useState(null);
  const [isBusy, setIsBusy] = useState(false);
  const state = override ?? stored;

  // Re-registering on each visit repairs a push subscription the browser rotated.
  useEffect(() => {
    if (stored !== "on") return undefined;
    let current = true;
    enablePush().then(result => { if (current) setBackground(result); });
    return () => { current = false; };
  }, [stored]);

  async function handleChange(event) {
    setIsBusy(true);
    try {
      const result = await setNotifications(event.target.checked);
      setOverride(result.state);
      setBackground(result.background);
    } finally { setIsBusy(false); }
  }

  const backgroundHint = state === "on" && background ? BACKGROUND_HINTS[background] : "";
  return <SettingRow title="Message alerts" titleFor="notify-toggle" hintId="notify-hint"
    hint={NOTIFICATION_HINTS[state] + (backgroundHint ? " " + backgroundHint : "")}>
    <input id="notify-toggle" type="checkbox" role="switch" className="switch" checked={state === "on"}
      disabled={isBusy || state === "unsupported"} aria-describedby="notify-hint" onChange={handleChange} />
  </SettingRow>;
}

function SessionSetting() {
  const [error, setError] = useState("");
  async function handleSignOut() {
    setError("");
    try { await signOutOfBrowser(); window.location.replace("/app"); }
    catch { setError("Could not sign out. Check your connection and try again."); }
  }
  return <SettingRow title="Sign out of this browser"
    hint="Ends this session. Keys and history stay on this browser so you can sign back in.">
    <button type="button" className="btn btn-secondary" onClick={handleSignOut}><Icon name="logout" />Sign out</button>
    {error && <p role="alert" className="notice notice-danger setting-error"><Icon name="alert" />{error}</p>}
  </SettingRow>;
}

export default function SettingsPage() {
  return <AccountShell>{(data, refresh) => <>
    <PageHeader eyebrow="Settings" title="Make it" accent="feel right."
      lede="Your profile, how Whispr looks, and how this browser behaves." />

    <PageSection id="profile-heading" title="Profile" description="Contacts find you by handle and see your display name.">
      {data.profile ? <ProfileForm profile={data.profile} onSaved={refresh} submitLabel="Save changes" />
        : <p className="muted">You have not set up a profile yet. <Link className="text-link" href="/app">Set up your profile</Link></p>}
    </PageSection>

    <PageSection id="appearance-heading" title="Appearance" description="Saved on this browser. System follows your device’s light or dark setting.">
      <ThemeControl name="settings-theme" />
    </PageSection>

    <PageSection id="browser-heading" title="This browser">
      <ul className="row-list">
        <SettingRow title="Device status"
          hint={`${data.device ? DEVICE_STATUS[data.device.status] || data.device.status : "Not set up"}. Devices, recovery and archive import live in Security.`}>
          <Link className="btn btn-secondary" href="/app/security"><Icon name="shield" />Open Security</Link>
        </SettingRow>
        <NotificationSetting />
        <SessionSetting />
      </ul>
    </PageSection>
  </>}</AccountShell>;
}
