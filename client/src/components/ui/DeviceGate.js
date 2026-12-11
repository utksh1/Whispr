"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/whispr/api";
import { assertIdentity, bindDevice, finishPairing, registerDevice } from "@/lib/whispr/device";
import { pairingCode } from "@/lib/whispr/keys";
import { readRecovery } from "@/lib/whispr/recovery";
import { startOnboarding } from "@/lib/whispr/onboarding";
import { SetupSteps } from "@/components/onboarding/SetupSteps";
import { Icon } from "./Icon";
import { EmptyState } from "./Page";
import { PageSkeleton } from "./Skeleton";
import { openVault, withAccountLock } from "@/lib/whispr/vault";

const PENDING_POLL_MS = 10000;
const SETUP_METHODS = {
  pair: "Approve this browser from a device you already use. Your history can be copied across.",
  recover: "Restore your account identity from your recovery file and its key. History stays on your old devices.",
  reset: "Start over with a new identity. Every existing device is signed out, and contacts will see the change.",
};

/**
 * Opens this browser's keys for the signed-in account and renders `children(state)` once the browser is an
 * active, enrolled device. Until then it shows the right step: set up, wait for approval, or recover.
 * `standalone` makes the setup heading the page's main heading (on Messages, which has no other).
 */
export function DeviceGate({ data, refresh, children, standalone = false, fallback = <PageSkeleton label="Opening this browser’s keys" /> }) {
  const account = data.account.id;
  const [state, setState] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState("pair");
  const Heading = standalone ? "h1" : "h2";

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
    const timer = setInterval(() => refresh(), PENDING_POLL_MS);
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
  if (state.error) return <EmptyState level={standalone ? 1 : 2} icon="alert" tone="danger" title="Device keys could not be opened" role="alert"
    action={<button type="button" className="btn btn-secondary" onClick={() => refresh()}>Check again</button>}>
    <p>Use a browser with Web Crypto, Web Locks and IndexedDB. If your keys are unreadable, use a fresh browser profile to pair or recover.</p>
  </EmptyState>;
  if (state.active && data.device?.id === state.local.id && data.device.status === "active" && state.local.identityKey === data.profile.identityKey) return children(state);
  if (state.code && data.device?.status === "pending") return <div className="setup">
    <span className="setup-icon" aria-hidden="true"><Icon name="devices" /></span>
    <Heading className="setup-title">Approve this <span className="serif">browser.</span></Heading>
    <p className="lede">On a device you already use, open <strong>Security</strong> and enter this code next to the waiting device.
      Check that both screens show the same numbers.</p>
    <div className="pairing">
      <p className="eyebrow">Pairing code</p>
      <output className="code-display pairing-code" aria-label="Pairing code">{state.code}</output>
      <p className="pairing-wait"><span className="spinner" aria-hidden="true" />Waiting for approval — this page checks every few seconds.</p>
      <button type="button" className="btn btn-secondary" onClick={() => refresh()}><Icon name="refresh" />Check approval</button>
    </div>
  </div>;
  if (data.device) return <EmptyState level={standalone ? 1 : 2} icon="devices" title="This session belongs to another device">
    <p>Sign out and sign in again to bind this browser’s own keys, or start setup in a fresh browser profile.</p>
  </EmptyState>;

  const hasIdentity = !!data.profile.identityKey;
  const reconnectable = state.local && state.local.identityKey === data.profile.identityKey;
  return <div className="setup">
    {!hasIdentity && <SetupSteps current={2} />}
    <Heading className="setup-title">Set up this <span className="serif">browser.</span></Heading>
    <p className="lede">Whispr makes this device’s private keys here, in this browser, and never sends them anywhere.
      A private window may lose its keys when it closes.</p>
    {reconnectable && <div className="notice setup-reconnect">
      <Icon name="key" /><span>This browser still has keys for your account.</span>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
        onClick={() => perform(() => bindDevice(data, state.local, state.keys))}>Reconnect existing device</button>
    </div>}
    <form className="card card-pad form setup-form" onSubmit={event => {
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
      {hasIdentity && <div className="field">
        <label htmlFor="setup-method">Setup method</label>
        <select id="setup-method" className="select" value={setup} onChange={event => setSetup(event.target.value)} aria-describedby="setup-method-hint">
          <option value="pair">Pair with another device</option><option value="recover">Use recovery file and key</option><option value="reset">Reset account identity</option>
        </select>
        <span id="setup-method-hint" className="field-hint">{SETUP_METHODS[setup]}</span>
      </div>}
      <label className="field">Device name<input className="input" name="label" required maxLength={64} defaultValue="This browser" /></label>
      {hasIdentity && setup === "recover" && <>
        <label className="field">Encrypted recovery file<input className="input" name="backup" type="file" accept=".json,application/json" required /></label>
        <label className="field">Recovery key<input className="input mono" name="secret" type="password" autoComplete="off" required /></label>
      </>}
      {hasIdentity && setup === "reset" && <>
        <p className="notice notice-warning"><Icon name="alert" />Reset revokes every existing device and replaces your account identity.
          Contacts will need to accept the new identity. Old history stays on those devices.</p>
        <label className="field">Type RESET to continue<input className="input mono" name="confirm" pattern="RESET" required autoComplete="off" /></label>
      </>}
      {feedback && <p className="notice notice-danger" role="alert"><Icon name="alert" />{feedback}</p>}
      <div className="form-actions">
        <button className={`btn ${setup === "reset" && hasIdentity ? "btn-danger" : "btn-primary"}`} disabled={busy}>
          {busy ? <><span className="spinner" aria-hidden="true" />Working…</> : <>Set up device<Icon name="arrow_right" className="btn-arrow" /></>}
        </button>
      </div>
    </form>
  </div>;
}

/**
 * For pages that only make sense on an enrolled browser (contacts, activity). Points to the setup flow
 * instead of embedding it, then opens the local vault through DeviceGate.
 */
export function RequireActiveDevice({ data, refresh, children }) {
  if (!data.profile || data.device?.status !== "active") {
    return <EmptyState icon="devices" title={data.profile ? "Set up this browser first" : "Finish your profile first"}
      action={<Link className="btn btn-primary" href="/app">Continue setup<Icon name="arrow_right" className="btn-arrow" /></Link>}>
      <p>{data.profile ? "This page uses keys stored on an active device. Set up or approve this browser to continue."
        : "Choose a display name and handle, then set up this browser."}</p>
    </EmptyState>;
  }
  return <DeviceGate key={data.account.id + data.device.id} data={data} refresh={refresh}>{children}</DeviceGate>;
}
