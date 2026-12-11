"use client";

import { usePathname } from "next/navigation";
import { AccountProvider, useAccountContext } from "@/lib/whispr/account-context";
import { MinimalFrame, WorkspaceFrame } from "./WorkspaceFrame";

/**
 * Chooses the frame for /app pages from the account state:
 * - /app before sign-in completes: the page owns the screen (loading splash or sign-in);
 * - signed in, or still loading another page: the full app frame, so it does not swap on arrival;
 * - signed out or unreachable elsewhere: a minimal frame around the page's own message.
 */
function ChromeSwitch({ children }) {
  const { status } = useAccountContext();
  const pathname = usePathname();
  if (pathname === "/app" && status !== "ready") return children;
  if (status === "ready" || status === "loading") return <WorkspaceFrame>{children}</WorkspaceFrame>;
  return <MinimalFrame>{children}</MinimalFrame>;
}

export function AppChrome({ children }) {
  return <AccountProvider><ChromeSwitch>{children}</ChromeSwitch></AccountProvider>;
}
