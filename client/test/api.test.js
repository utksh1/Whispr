import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, ApiError } from "../src/lib/whispr/api";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
describe("Whispr API client", () => {
  it("sends credentialed, uncached requests and CSRF headers on writes", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ profile: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await apiRequest("/v1/me/profile", { method: "PUT", body: { handle: "alice", displayName: "Alice" } });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/v1/me/profile"), expect.objectContaining({
      credentials: "include", cache: "no-store", method: "PUT",
      headers: { "X-Whispr-CSRF": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "alice", displayName: "Alice" }),
    }));
  });
  it("surfaces authorization failures without treating them as successful data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "device_not_active" }), { status: 403 })));
    await expect(apiRequest("/v1/directory?q=a")).rejects.toMatchObject({ status: 403, code: "device_not_active" });
    await expect(apiRequest("/v1/directory?q=a")).rejects.toBeInstanceOf(ApiError);
  });
  it("reports a stalled request as a network failure instead of hanging", async () => {
    vi.useFakeTimers();
    // AbortSignal.timeout uses a native clock that fake timers do not drive; rebuild it on setTimeout.
    vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    const hang = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
    vi.stubGlobal("fetch", vi.fn(hang));
    const pending = apiRequest("/v1/mailbox");
    const assertion = expect(pending).rejects.toThrow(TypeError);
    await vi.advanceTimersByTimeAsync(30001);
    await assertion;
    vi.useRealTimers();
  });
  it("handles empty logout responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(apiRequest("/auth/logout", { method: "POST" })).resolves.toBeNull();
  });
});
