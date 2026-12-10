"use client";

import { useState } from "react";
import { signOutOfBrowser } from "@/lib/whispr/push";
import { BottomNavBar } from "./BottomNavBar";
import { TopAppBar } from "./TopAppBar";

/** App chrome shared by every signed-in page: top bar, scrollable content and mobile navigation. */
export function WorkspaceFrame({ children, wide = false }) {
  const [logoutError, setLogoutError] = useState("");

  async function handleLogout() {
    setLogoutError("");
    try {
      await signOutOfBrowser();
      window.location.replace("/app");
    } catch {
      setLogoutError("Could not sign out. Check your connection and try again.");
    }
  }

  return <main className="workspace-page">
    <a href="#workspace-main" className="skip-link">Skip to content</a>
    <TopAppBar onLogout={handleLogout} />
    <section id="workspace-main" tabIndex={-1} className={`workspace-content${wide ? " is-wide" : ""}`}>
      <div className={`workspace-inner${wide ? " is-wide" : ""}`}>
        {logoutError && <p role="alert" className="auth-error">{logoutError}</p>}
        {children}
      </div>
    </section>
    <BottomNavBar />
  </main>;
}
