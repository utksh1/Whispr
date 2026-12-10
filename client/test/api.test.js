import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, ApiError } from "../src/lib/whispr/api";

afterEach(() => vi.unstubAllGlobals());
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
  it("handles empty logout responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(apiRequest("/auth/logout", { method: "POST" })).resolves.toBeNull();
  });
});
