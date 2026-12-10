"use client";

import { useAccount } from "@/lib/whispr/use-account";
import { WorkspaceFrame } from "./WorkspaceFrame";

/** Loads the signed-in account and renders `children(data, refresh)` once it is available. */
export function AccountShell({ children, wide = false }) {
  const account = useAccount();
  return <WorkspaceFrame wide={wide}>
    {account.status === "loading" && <p role="status" className="workspace-loading">Loading your account…</p>}
    {account.status === "error" && <div className="workspace-empty"><div><h2>Could not reach Whispr</h2>
      <p>Check that the API is running and configured for this website.</p>
      <button type="button" className="workspace-link" onClick={() => account.refresh()}>Try again ↗</button></div></div>}
    {account.status === "signed-out" && <div className="workspace-empty"><div><h2>Sign in to continue</h2>
      <p>Your account is not signed in.</p><a className="workspace-link" href="/app">Go to sign in ↗</a></div></div>}
    {account.status === "ready" && children(account.data, account.refresh)}
  </WorkspaceFrame>;
}
