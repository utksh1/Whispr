"use client";

import { createContext, useContext, useMemo } from "react";
import { useAccount } from "./use-account";

const AccountContext = createContext(null);

/**
 * Loads the signed-in account once for every page under /app, so moving between pages does not refetch
 * /v1/me or remount the app frame. Pages call `refresh()` when they change account or device state.
 */
export function AccountProvider({ children }) {
  const { status, data, refresh } = useAccount();
  const value = useMemo(() => ({ status, data, refresh }), [status, data, refresh]);
  return <AccountContext value={value}>{children}</AccountContext>;
}

/** @returns {{ status: "loading"|"ready"|"signed-out"|"error", data: object|null, refresh: () => Promise<void> }} */
export function useAccountContext() {
  const value = useContext(AccountContext);
  if (!value) throw new Error("useAccountContext must be used inside AccountProvider");
  return value;
}
