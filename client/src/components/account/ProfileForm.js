"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/whispr/api";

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

  return <form className="auth-panel auth-form profile-form" onSubmit={handleSubmit}>
    <label>Display name
      <input required minLength={1} maxLength={64} value={displayName} autoComplete="nickname"
        onChange={event => setDisplayName(event.target.value)} />
    </label>
    <label>Handle
      <span className="handle-input"><span aria-hidden="true">@</span>
        <input required minLength={3} maxLength={32} pattern={HANDLE_PATTERN} value={handle} autoComplete="username"
          spellCheck={false} aria-describedby="handle-hint" onChange={event => setHandle(event.target.value.toLowerCase())} />
      </span>
    </label>
    <p id="handle-hint" className="workspace-note">
      3–32 letters, numbers, underscores or hyphens; start with a letter or number.
      {profile && " Changing your handle does not affect existing conversations."}
    </p>
    {error && <p role="alert" className="auth-error">{error}</p>}
    {notice && <p role="status" className="form-notice">{notice}</p>}
    <button className="auth-submit" disabled={isBusy || unchanged}>{isBusy ? "Saving…" : submitLabel}<span aria-hidden="true">↗</span></button>
  </form>;
}
