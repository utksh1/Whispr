"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/whispr/api";
import { approveDevice, assertIdentity, bindDevice, finishPairing, registerDevice } from "@/lib/whispr/device";
import { prepareHistory, sendHistory } from "@/lib/whispr/history";
import { pairingCode } from "@/lib/whispr/keys";
import { createRecovery, downloadRecovery, readRecovery, importLegacyArchive } from "@/lib/whispr/recovery";
import { startOnboarding } from "@/lib/whispr/onboarding";
import { SetupSteps } from "@/components/onboarding/SetupSteps";
import { ListSkeleton, PageSkeleton } from "@/components/ui/Skeleton";
import { openVault, withAccountLock } from "@/lib/whispr/vault";

const HISTORY_ERRORS = {
  history_target_unavailable: "That device is not ready to receive history yet. Wait until it finishes setup, then use Copy history.",
  history_too_large: "This history is too large to copy in one transfer.",
  history_target_busy: "That device already has history copies waiting. Open Whispr there so it can take them, then try again.",
  identity_mismatch: "Your account identity changed. Reload this page before copying history.",
};

export function DeviceGate({ data, refresh, children, fallback = <PageSkeleton label="Opening this browser’s keys" /> }) {
  const account = data.account.id;
  const [state, setState] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState("pair");

  const inspect = useCallback(() => withAccountLock(account, async () => {
    const vault = await openVault(account);
    const local = await vault.get("device", "current");
    if (!local) return { vault };
    const keys = await vault.getKeys(local.id);
    if (!keys) throw new Error("missing_device_keys");
    if (data.device?.id !== local.id) return { vault, local, keys };
    if (data.device.status === "pending") return { vault, local, keys, code: await pairingCode(local.signingKey) };
    if (data.device.status !== "active") return { vault, local, keys };
    const current = await finishPairing(vault, data, local, keys);
    await assertIdentity(current.identityJwk, data.profile.identityKey);
    if (!current.enrolled) await vault.put("device", "current", { ...current, enrolled: true });
    return { vault, local: current, keys, active: true };
  }), [account, data]);

  useEffect(() => {
    let cancelled = false;
    inspect().then(result => { if (!cancelled) setState(result); })
      .catch(() => { if (!cancelled) setState({ error: true }); });
    return () => { cancelled = true; };
  }, [inspect]);

  useEffect(() => {
    if (data.device?.status !== "pending") return;
    const timer = setInterval(() => refresh(), 10000);
    return () => clearInterval(timer);
  }, [data.device?.status, refresh]);

  async function perform(task) {
    setBusy(true);
    setFeedback("");
    try {
      await withAccountLock(account, async () => {
        const current = await apiRequest("/v1/me");
        if (current.account.id !== account || current.device?.id !== data.device?.id) throw new Error("session_changed");
        await task();
      });
      await refresh();
    } catch (error) {
      setFeedback(error.code === "device_unavailable"
        ? "This device was revoked or expired. Choose a new setup method below."
        : "Could not complete device setup. Check your connection, files and device status, then try again.");
    } finally { setBusy(false); }
  }

  if (!state) return fallback;
  if (state.error) return <div className="workspace-empty"><div><h2>Device keys could not be opened</h2>
    <p>Use a browser with Web Crypto, Web Locks and IndexedDB. If your keys are unreadable, use a fresh browser profile to pair or recover.</p>
    <button className="workspace-link" onClick={() => refresh()}>Check again</button>
  </div></div>;
  if (state.active && data.device?.id === state.local.id && data.device.status === "active" && state.local.identityKey === data.profile.identityKey) return children(state);
  if (state.code && data.device?.status === "pending") return <div className="workspace-empty"><div>
    <h2>Approve this browser</h2>
    <p>On an active device, open Security and enter this code next to the pending device.</p>
    <output className="whispr-code" aria-label="Pairing code">{state.code}</output>
    <button className="workspace-link" onClick={() => refresh()}>Check approval</button>
  </div></div>;
  if (data.device) return <div className="workspace-empty"><div><h2>This session belongs to another device</h2>
    <p>Sign out and sign in again to bind the browser’s own keys, or start setup in a fresh browser profile.</p></div></div>;

  const hasIdentity = !!data.profile.identityKey;
  return <div className="workspace-empty"><div className="w-full">
    {!hasIdentity && <SetupSteps current={2} />}
    <h2>Set up this browser</h2>
    <p>Whispr generates and stores this device’s private keys in this browser. A private window may lose its keys when closed.</p>
    {state.local && state.local.identityKey === data.profile.identityKey && <button className="workspace-link" disabled={busy}
      onClick={() => perform(() => bindDevice(data, state.local, state.keys))}>Reconnect existing device</button>}
    <form className="auth-form whispr-form" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const mode = hasIdentity ? setup : "first";
      perform(async () => {
        const backup = mode === "recover" ? await readRecovery(fields.get("backup"), fields.get("secret"), data) : undefined;
        if (mode === "reset" && fields.get("confirm") !== "RESET") throw new Error("confirmation_required");
        await registerDevice(state.vault, data, mode, fields.get("label").trim(), backup);
        await startOnboarding(state.vault, mode);
      });
    }}>
      {hasIdentity && <label>Setup method<select value={setup} onChange={event => setSetup(event.target.value)}>
        <option value="pair">Pair with another device</option><option value="recover">Use recovery file and key</option><option value="reset">Reset account identity</option>
      </select></label>}
      <label>Device name<input name="label" required maxLength={64} defaultValue="This browser" /></label>
      {hasIdentity && setup === "recover" && <>
        <label>Encrypted recovery file<input name="backup" type="file" accept=".json,application/json" required /></label>
        <label>Recovery key<input name="secret" type="password" autoComplete="off" required /></label>
      </>}
      {hasIdentity && setup === "reset" && <>
        <p>Reset revokes every existing device and replaces your account identity. Contacts will need to accept the new identity. Old device history stays on those devices.</p>
        <label>Type RESET to continue<input name="confirm" pattern="RESET" required autoComplete="off" /></label>
      </>}
      <button className="auth-submit" disabled={busy}>{busy ? "Working…" : "Set up device"}</button>
      {feedback && <p className="auth-error" role="alert">{feedback}</p>}
    </form>
  </div></div>;
}

/**
 * For pages that only make sense on an enrolled browser (contacts, activity). Points to the setup flow
 * instead of embedding it, then opens the local vault through DeviceGate.
 */
export function RequireActiveDevice({ data, refresh, children }) {
  if (!data.profile || data.device?.status !== "active") {
    return <div className="workspace-empty"><div>
      <h2>{data.profile ? "Set up this browser first" : "Finish your profile first"}</h2>
      <p>{data.profile ? "This page uses keys stored on an active device. Set up or approve this browser to continue."
        : "Choose a display name and handle, then set up this browser."}</p>
      <Link className="workspace-link" href="/app">Continue setup ↗</Link>
    </div></div>;
  }
  return <DeviceGate key={data.account.id + data.device.id} data={data} refresh={refresh}>{children}</DeviceGate>;
}

export function DeviceSettings({ data, refresh, state }) {
  const [devices, setDevices] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [backup, setBackup] = useState(null);
  const [busy, setBusy] = useState(false);
  const account = data.account.id;

  const load = useCallback(signal => apiRequest("/v1/devices", { signal })
    .then(result => { if (!signal?.aborted) setDevices(result.devices); }), []);
  useEffect(() => {
    const controller = new AbortController();
    const update = () => load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError("Could not load devices.");
    });
    update();
    const timer = setInterval(update, 15000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [load]);

  /** Runs `task` under the account lock after re-checking the session. Returns whether it succeeded. */
  async function perform(task) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await withAccountLock(account, async () => {
        const current = await apiRequest("/v1/me");
        if (current.account.id !== account || current.device?.id !== state.local.id) throw new Error("session_changed");
        await task();
      });
      return true;
    } catch (error) {
      setError(error.message === "pairing_code_mismatch" ? "The pairing code does not match." : "The action failed. Check your connection and details, then try again.");
      return false;
    } finally { setBusy(false); }
  }

  /** Snapshots history under the lock, then uploads it without holding the lock so messaging keeps working. */
  async function copyHistory(device) {
    setBusy(true);
    setError("");
    try {
      const prepared = await withAccountLock(account, () => prepareHistory(state.vault, account));
      setNotice(`Copying ${prepared.messages} messages to ${device.label}…`);
      await sendHistory({ account, local: state.local, keys: state.keys, targetId: device.id, prepared,
        onProgress: (sent, total) => setNotice(`Copying history to ${device.label}: part ${sent} of ${total} sent…`) });
      setNotice(`History sent to ${device.label}. It appears there the next time that device syncs.`);
    } catch (copyError) {
      setNotice("");
      setError(HISTORY_ERRORS[copyError.message] ?? "Could not copy history. Check your connection, then use Copy history to try again.");
    } finally { setBusy(false); }
  }

  return <div className="whispr-settings">
    <section className="workspace-empty"><div className="w-full"><h2>Devices</h2>
      <p>Compare the code shown on the new browser before you approve it.</p>
      {devices ? <ul>{devices.map(device => <li className="whispr-device" key={device.id}>
        <div className="directory-result"><strong>{device.label}{device.current ? " (this device)" : ""}</strong><span>{device.status}</span></div>
        {device.status === "pending" && <form className="auth-form whispr-form" onSubmit={async event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const approved = await perform(async () => {
            await approveDevice(account, state.local, state.keys, device, fields.get("code"));
            await load();
            setNotice("Device approved.");
          });
          if (approved && fields.get("history") === "on") await copyHistory(device);
        }}>
          <label>Pairing code for {device.label}<input name="code" placeholder="0000 0000 0000 0000" maxLength={19} required autoComplete="off" /></label>
          <label className="whispr-check"><input type="checkbox" name="history" defaultChecked /> Copy my message history to this device</label>
          <button className="auth-submit" disabled={busy}>Approve device</button>
        </form>}
        {device.status === "active" && !device.current && <button className="workspace-link" disabled={busy}
          onClick={() => copyHistory(device)}>Copy history to {device.label}</button>}
        {device.status !== "revoked" && <button className="workspace-link" disabled={busy} onClick={() => {
          if (!window.confirm("Revoke this device and remove its pending messages?")) return;
          perform(async () => {
            await apiRequest("/v1/devices/" + device.id + "/revoke", { method: "POST", body: {} });
            if (device.current) await refresh();
            else await load();
          });
        }}>Revoke {device.label}</button>}
      </li>)}</ul> : <ListSkeleton label="Loading devices" count={2} />}
    </div></section>
    <section className="workspace-empty"><div className="w-full"><h2>Account recovery</h2>
      <p>Save a recovery file and keep its key separately. Together they can restore your account identity after Google sign-in. Conversation history and device keys remain on their original devices.</p>
      <button className="workspace-link" disabled={busy} onClick={() => perform(async () => setBackup(await createRecovery(account, state.local)))}>Create recovery file</button>
      {backup && <div className="whispr-form">
        <label htmlFor="recovery-key">Copy and save this recovery key</label>
        <input id="recovery-key" className="whispr-secret" readOnly value={backup.secret} spellCheck={false} />
        <button className="workspace-link" onClick={() => {
          downloadRecovery(backup.file);
          state.vault.put("meta", "recovery", { savedAt: Date.now() })
            .catch(() => setError("The file downloaded, but this browser could not record that it was saved."));
        }}>Download encrypted file</button>
        <button className="workspace-link ml-4" onClick={() => setBackup(null)}>Hide key</button>
      </div>}
    </div></section>
    <section className="workspace-empty"><div className="w-full"><h2>Import an older conversation archive</h2>
      <p>Import a Whispr JSON archive into this browser. For an encrypted legacy export, enter the old backup password. Imported messages stay in a separate, read-only archive and are encrypted on this device.</p>
      <form className="auth-form whispr-form" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        perform(async () => {
          await importLegacyArchive(state.vault, fields.get("archive"), fields.get("password"));
          form.reset();
          setNotice("Archive imported. Open Messages to read it.");
        });
      }}>
        <label>Conversation archive<input name="archive" type="file" accept=".json,application/json" required /></label>
        <label>Old backup password (encrypted archives only)<input name="password" type="password" autoComplete="off" /></label>
        <button className="auth-submit" disabled={busy}>Import archive</button>
      </form>
    </div></section>
    {error && <p className="auth-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
