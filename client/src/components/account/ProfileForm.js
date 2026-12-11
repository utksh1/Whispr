"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/whispr/api";
import { Icon } from "@/components/ui/Icon";

const HANDLE_PATTERN = "[a-zA-Z0-9][a-zA-Z0-9_\\-]{2,31}";
const ERRORS = {
  handle_taken: "That handle is already in use.",
  invalid_handle: "Handles use 3–32 letters, numbers, underscores or hyphens.",
};

/** Creates or updates the directory profile. Calls `onSaved()` after a successful save. */
export function ProfileForm({ profile, onSaved, submitLabel = "Save profile" }) {
  const [handle, setHandle] = useState(profile?.handle ?? "");
  const [displayName, setDisplayName] = useState(profile?.displayName ?? "");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const unchanged = !!profile && handle === profile.handle && displayName.trim() === profile.displayName;

  async function handleSubmit(event) {
    event.preventDefault();
    setIsBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest("/v1/me/profile", { method: "PUT", body: { handle, displayName: displayName.trim() } });
      if (profile) setNotice("Profile saved.");
      await onSaved();
    } catch (saveError) {
      setError(ERRORS[saveError.code] || "Could not save your profile. Check your details and try again.");
    } finally {
      setIsBusy(false);
    }
  }

  return <form className="card card-pad form profile-form" onSubmit={handleSubmit}>
    <label className="field">Display name
      <input className="input" required minLength={1} maxLength={64} value={displayName} autoComplete="nickname"
        placeholder="How people see you" onChange={event => setDisplayName(event.target.value)} />
    </label>
    <div className="field">
      <label htmlFor="profile-handle">Handle</label>
      <span className="input-affix"><span aria-hidden="true">@</span>
        <input id="profile-handle" className="input" required minLength={3} maxLength={32} pattern={HANDLE_PATTERN} value={handle}
          autoComplete="username" spellCheck={false} aria-describedby="handle-hint" placeholder="yourname"
          onChange={event => setHandle(event.target.value.toLowerCase())} />
      </span>
      <span id="handle-hint" className="field-hint">
        3–32 letters, numbers, underscores or hyphens, starting with a letter or number.
        {profile && " Changing your handle does not affect existing conversations."}
      </span>
    </div>
    {error && <p role="alert" className="notice notice-danger"><Icon name="alert" />{error}</p>}
    {notice && <p role="status" className="notice notice-success"><Icon name="check" />{notice}</p>}
    <div className="form-actions">
      <button className="btn btn-primary" disabled={isBusy || unchanged}>
        {isBusy ? <><span className="spinner" aria-hidden="true" />Saving…</> : <>{submitLabel}<Icon name="arrow_right" className="btn-arrow" /></>}
      </button>
    </div>
  </form>;
}
