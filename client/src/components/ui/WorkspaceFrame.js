"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useMemo, useState, ViewTransition } from "react";
import { AnimatePresence, m } from "motion/react";
import { NOTICE } from "@/lib/ui/motion";
import { setTheme } from "@/lib/ui/theme";
import { useAccountContext } from "@/lib/whispr/account-context";
import { signOutOfBrowser } from "@/lib/whispr/push";
import { MobileHeader, SideRail, TabBar } from "./AppNavigation";
import { CommandsProvider } from "./CommandPalette";
import { ConfirmProvider } from "./Dialog";
import { PRIMARY_NAV, SECONDARY_NAV } from "./navigation";

/** Commands every signed-in page offers in the palette; pages add their own (Messages adds conversations). */
function useBaseCommands(onLogout) {
  return useMemo(() => [
    ...[...PRIMARY_NAV, ...SECONDARY_NAV].map(item => ({ id: "go:" + item.path, label: item.label, icon: item.icon,
      href: item.path, group: "Go to", keywords: item.path === "/app/security" ? "devices pairing recovery archive" : "" })),
    { id: "act:find", label: "Find a contact", icon: "user_plus", href: "/app/contacts", group: "Actions", keywords: "search handle new" },
    { id: "act:theme-light", label: "Use light theme", icon: "sun", run: () => setTheme("light"), group: "Actions", keywords: "appearance" },
    { id: "act:theme-dark", label: "Use dark theme", icon: "moon", run: () => setTheme("dark"), group: "Actions", keywords: "appearance" },
    { id: "act:theme-system", label: "Match system theme", icon: "monitor", run: () => setTheme("system"), group: "Actions", keywords: "appearance" },
    { id: "act:signout", label: "Sign out", icon: "logout", run: onLogout, group: "Actions" },
  ], [onLogout]);
}

/**
 * App chrome for every signed-in page: side rail (tablet and up), header and tab bar (phones), the command
 * palette and confirmation dialogs. Messages fills the whole content area; other pages use a reading column.
 */
export function WorkspaceFrame({ children }) {
  const pathname = usePathname();
  const { data } = useAccountContext();
  const [logoutError, setLogoutError] = useState("");
  const full = pathname === "/app";

  const handleLogout = useCallback(async () => {
    setLogoutError("");
    try {
      await signOutOfBrowser();
      window.location.replace("/app");
    } catch {
      setLogoutError("Could not sign out. Check your connection and try again.");
    }
  }, []);
  const baseCommands = useBaseCommands(handleLogout);

  return <CommandsProvider baseCommands={baseCommands}>
    <ConfirmProvider>
      <div className={`app${full ? " is-full" : ""}`}>
        <a href="#workspace-main" className="skip-link">Skip to content</a>
        <SideRail account={data} onLogout={handleLogout} />
        <MobileHeader account={data} onLogout={handleLogout} />
        <main id="workspace-main" tabIndex={-1} className="app-main">
          <AnimatePresence>
            {logoutError && <m.p key="logout" role="alert" className="notice notice-danger app-banner" {...NOTICE}>{logoutError}</m.p>}
          </AnimatePresence>
          {/* Each page rises in on navigation (View Transitions; browsers without them simply swap). */}
          <ViewTransition key={pathname} enter="page-fade" exit="none" default="none">
            <div className={full ? "app-full" : "app-page"}>{children}</div>
          </ViewTransition>
        </main>
        <TabBar />
      </div>
    </ConfirmProvider>
  </CommandsProvider>;
}

/** Signed-out and error states outside /app itself: just the brand and a centred message. */
export function MinimalFrame({ children }) {
  return <div className="minimal">
    <header className="minimal-header">
      <Link href="/" className="brand"><span className="brand-mark" aria-hidden="true">w</span>whispr<span className="brand-dot">.</span></Link>
    </header>
    <main id="workspace-main" className="minimal-main">{children}</main>
  </div>;
}
