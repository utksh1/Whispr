"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { useAccount } from "./use-account";

const AccountContext = createContext(null);

/**
 * Loads the signed-in account for every page under /app without remounting the app frame between pages.
 * It re-checks /v1/me in the background on each navigation and when the tab becomes visible again, so a
 * device revoked elsewhere or an expired session is noticed on any page, not only in Messages.
 * Pages call `refresh()` after they change account or device state themselves.
 */
export function AccountProvider({ children }) {
  const { status, data, refresh, revalidate } = useAccount();
  const pathname = usePathname();
  const firstPath = useRef(pathname);

  useEffect(() => {
    if (pathname === firstPath.current) return;
    firstPath.current = null;
    revalidate();
  }, [pathname, revalidate]);

  useEffect(() => {
    const handleVisibility = () => { if (document.visibilityState === "visible") revalidate(); };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [revalidate]);

  const value = useMemo(() => ({ status, data, refresh }), [status, data, refresh]);
  return <AccountContext value={value}>{children}</AccountContext>;
}

/** @returns {{ status: "loading"|"ready"|"signed-out"|"error", data: object|null, refresh: () => Promise<void> }} */
export function useAccountContext() {
  const value = useContext(AccountContext);
  if (!value) throw new Error("useAccountContext must be used inside AccountProvider");
  return value;
}
