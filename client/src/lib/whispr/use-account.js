"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api";

export function useAccount() {
  const [state, setState] = useState({ status: "loading", data: null });
  const refresh = useCallback(async (signal) => {
    try {
      const data = await apiRequest("/v1/me", { signal });
      if (!signal?.aborted) setState({ status: "ready", data });
    } catch (error) {
      if (!signal?.aborted) setState({ status: error.status === 401 ? "signed-out" : "error", data: null });
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    apiRequest("/v1/me", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ status: "ready", data });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ status: error.status === 401 ? "signed-out" : "error", data: null });
    });
    return () => controller.abort();
  }, []);
  return { ...state, refresh };
}
