"use client";

import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { apiRequest } from "@/lib/whispr/api";
import { approveDevice } from "@/lib/whispr/device";
import { prepareHistory, sendHistory } from "@/lib/whispr/history";
import { createRecovery, downloadRecovery, importLegacyArchive } from "@/lib/whispr/recovery";
import { withAccountLock } from "@/lib/whispr/vault";
import { NOTICE } from "@/lib/ui/motion";
import { useConfirm } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { PageSection } from "@/components/ui/Page";
import { ListSkeleton } from "@/components/ui/Skeleton";

const DEVICES_POLL_MS = 15000;
const DEVICE_STATUS = { active: "Active", pending: "Waiting for approval", revoked: "Revoked", expired: "Expired" };
const STATUS_TONE = { active: "chip-success", pending: "chip-warning", revoked: "chip-danger", expired: "" };
const HISTORY_ERRORS = {
  history_target_unavailable: "That device is not ready to receive history yet. Wait until it finishes setup, then use Copy history.",
  history_too_large: "This history is too large to copy in one transfer.",
  history_target_busy: "That device already has history copies waiting. Open Whispr there so it can take them, then try again.",
  identity_mismatch: "Your account identity changed. Reload this page before copying history.",
};

/** Formats a pairing code as it is typed: digits only, in groups of four ("0000 0000 0000 0000"). */
function formatPairingInput(event) {
  const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 16);
  event.currentTarget.value = digits.replace(/(\d{4})(?=\d)/g, "$1 ");
}

function DeviceRow({ device, busy, onApprove, onCopyHistory, onRevoke }) {
  return <li className="row device-row can-wrap">
    <span className="device-icon" aria-hidden="true"><Icon name="devices" /></span>
    <div className="row-main">
      <div className="row-title">
        <h3>{device.label}</h3>
        {device.current && <span className="chip">This device</span>}
        <span className={`chip chip-dot ${STATUS_TONE[device.status] ?? ""}`}>{DEVICE_STATUS[device.status] ?? device.status}</span>
      </div>
      {device.status === "pending" && <form className="device-approve" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        onApprove(device, fields.get("code"), fields.get("history") === "on");
      }}>
        <label className="field">Pairing code for {device.label}
          <input className="input mono" name="code" placeholder="0000 0000 0000 0000" maxLength={19} required autoComplete="off"
            inputMode="numeric" onInput={formatPairingInput} />
        </label>
        <label className="check"><input type="checkbox" name="history" defaultChecked /> Copy my message history to this device</label>
        <div><button className="btn btn-primary" disabled={busy}><Icon name="check" />Approve device</button></div>
      </form>}
    </div>
    <div className="device-actions">
      {device.status === "active" && !device.current && <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
        onClick={() => onCopyHistory(device)}><Icon name="copy" />Copy history to {device.label}</button>}
      {device.status !== "revoked" && <button type="button" className="btn btn-danger-quiet btn-sm" disabled={busy}
        onClick={() => onRevoke(device)}>Revoke {device.label}</button>}
    </div>
  </li>;
}

function RecoveryKey({ backup, onDownload, onHide }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(backup.secret);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }
  return <div className="recovery-key">
    <label className="field" htmlFor="recovery-key">Copy and save this recovery key</label>
    <div className="recovery-key-row">
      <input id="recovery-key" className="input mono" readOnly value={backup.secret} spellCheck={false}
        onFocus={event => event.currentTarget.select()} />
      <button type="button" className="btn btn-secondary" onClick={copy}><Icon name={copied ? "check" : "copy"} />{copied ? "Copied" : "Copy key"}</button>
    </div>
    {copyError && <p className="notice notice-warning" role="alert"><Icon name="alert" />Could not copy. Select the key and copy it by hand.</p>}
    <p className="field-hint">Keep the key somewhere separate from the file, such as a password manager.</p>
    <div className="form-actions">
      <button type="button" className="btn btn-primary" onClick={onDownload}><Icon name="download" />Download encrypted file</button>
      <button type="button" className="btn btn-ghost" onClick={onHide}>Hide key</button>
    </div>
  </div>;
}

/** Security page: trusted devices, account recovery and archive import, for an active device. */
export function DeviceSettings({ data, refresh, state }) {
  const [devices, setDevices] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [backup, setBackup] = useState(null);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const account = data.account.id;

  const load = useCallback(signal => apiRequest("/v1/devices", { signal })
    .then(result => { if (!signal?.aborted) setDevices(result.devices); }), []);
  useEffect(() => {
    const controller = new AbortController();
    const update = () => load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError("Could not load devices.");
    });
    update();
    const timer = setInterval(update, DEVICES_POLL_MS);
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
    } catch (failure) {
      setError(failure.message === "pairing_code_mismatch" ? "The pairing code does not match." : "The action failed. Check your connection and details, then try again.");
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

  async function approve(device, code, withHistory) {
    const approved = await perform(async () => {
      await approveDevice(account, state.local, state.keys, device, code);
      await load();
      setNotice("Device approved.");
    });
    if (approved && withHistory) await copyHistory(device);
  }

  async function revoke(device) {
    const confirmed = await confirm({ title: `Revoke ${device.label}?`, tone: "danger", confirmLabel: "Revoke device",
      body: device.current ? "This signs this browser out and removes its pending messages. You will need to set it up again."
        : "It is signed out at once and its pending messages are removed. History already on it stays there." });
    if (!confirmed) return;
    await perform(async () => {
      await apiRequest("/v1/devices/" + device.id + "/revoke", { method: "POST", body: {} });
      if (device.current) await refresh();
      else await load();
    });
  }

  return <div className="settings-stack">
    <div className="status-slot">
      <AnimatePresence>
        {error && <m.p key="error" className="notice notice-danger" role="alert" {...NOTICE}><Icon name="alert" />{error}</m.p>}
        {notice && <m.p key="notice" className="notice notice-success" role="status" {...NOTICE}><Icon name="check" />{notice}</m.p>}
      </AnimatePresence>
    </div>

    <PageSection id="devices-heading" title="Devices"
      description="Every browser that can read your messages. Before approving a new one, check its code matches the one on its screen.">
      {devices ? <ul className="row-list">{devices.map(device => <DeviceRow key={device.id} device={device} busy={busy}
        onApprove={approve} onCopyHistory={copyHistory} onRevoke={revoke} />)}</ul>
        : <ListSkeleton label="Loading devices" count={2} />}
    </PageSection>

    <PageSection id="recovery-heading" title="Account recovery"
      description="A recovery file and its separate key restore your account identity after you sign in with Google. Conversation history and device keys stay on their original devices.">
      <div className="card card-pad">
        {backup ? <RecoveryKey backup={backup} onHide={() => setBackup(null)} onDownload={() => {
          downloadRecovery(backup.file);
          state.vault.put("meta", "recovery", { savedAt: Date.now() })
            .catch(() => setError("The file downloaded, but this browser could not record that it was saved."));
        }} /> : <div className="row-inline">
          <span className="feature-icon" aria-hidden="true"><Icon name="key" /></span>
          <p className="muted">Make a new recovery file any time. Each new file replaces the one before it.</p>
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => perform(async () => setBackup(await createRecovery(account, state.local)))}>Create recovery file</button>
        </div>}
      </div>
    </PageSection>

    <PageSection id="archive-heading" title="Import an older conversation archive"
      description="Import a Whispr JSON archive into this browser. Imported messages stay in a separate, read-only archive, encrypted on this device.">
      <form className="card card-pad form" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        perform(async () => {
          await importLegacyArchive(state.vault, fields.get("archive"), fields.get("password"));
          form.reset();
          setNotice("Archive imported. Open Messages to read it.");
        });
      }}>
        <label className="field">Conversation archive<input className="input" name="archive" type="file" accept=".json,application/json" required /></label>
        <label className="field">Old backup password (encrypted archives only)<input className="input" name="password" type="password" autoComplete="off" /></label>
        <div className="form-actions"><button className="btn btn-primary" disabled={busy}><Icon name="archive" />Import archive</button></div>
      </form>
    </PageSection>
  </div>;
}
