"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api";

const failed = error => ({ status: error.status === 401 ? "signed-out" : "error", data: null });

/** Keeps the previous object when /v1/me returns the same account, so consumers do not re-run their effects. */
function settle(previous, data) {
  const unchanged = previous.status === "ready" && JSON.stringify(previous.data) === JSON.stringify(data);
  return unchanged ? previous : { status: "ready", data };
}

export function useAccount() {
  const [state, setState] = useState({ status: "loading", data: null });

  const refresh = useCallback(async (signal) => {
    try {
      const data = await apiRequest("/v1/me", { signal });
      if (!signal?.aborted) setState(previous => settle(previous, data));
    } catch (error) {
      if (!signal?.aborted) setState(failed(error));
    }
  }, []);

  /**
   * Background check (navigation, returning to the tab): picks up a revoked device, an expired session or a
   * changed identity, but a passing network error leaves the current screen alone instead of replacing it.
   */
  const revalidate = useCallback(async () => {
    try {
      const data = await apiRequest("/v1/me");
      setState(previous => settle(previous, data));
    } catch (error) {
      if (error.status === 401) setState(failed(error));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest("/v1/me", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ status: "ready", data });
    }).catch(error => {
      if (!controller.signal.aborted) setState(failed(error));
    });
    return () => controller.abort();
  }, []);

  return { ...state, refresh, revalidate };
}
