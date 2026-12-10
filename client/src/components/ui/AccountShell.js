"use client";


import { useState } from "react";
import { TopAppBar } from "./TopAppBar";
import { BottomNavBar } from "./BottomNavBar";
import { signOut } from "@/lib/whispr/api";
import { useAccount } from "@/lib/whispr/use-account";

export function AccountShell({ children }) {
  const account = useAccount();
  const [logoutError, setLogoutError] = useState("");
  async function logout() {
    try { await signOut(); window.location.replace("/app"); }
    catch { setLogoutError("Could not sign out. Check your connection and try again."); }
  }
  return <main className="workspace-page">
    <TopAppBar onLogout={logout} />
    <section className="workspace-content"><div className="workspace-inner">
      {logoutError && <p role="alert" className="auth-error">{logoutError}</p>}
      {account.status === "loading" && <p role="status">Loading your account…</p>}
      {account.status === "error" && <div className="workspace-empty"><div><h2>Could not reach Whispr</h2><p>Check that the API is running and configured for this website.</p><button className="workspace-link" onClick={() => account.refresh()}>Try again ↗</button></div></div>}
      {account.status === "signed-out" && <div className="workspace-empty"><div><h2>Sign in to continue</h2><p>Your account is not signed in.</p><a className="workspace-link" href="/app">Go to sign in ↗</a></div></div>}
      {account.status === "ready" && children(account.data, account.refresh)}
    </div></section><BottomNavBar />
  </main>;
}
