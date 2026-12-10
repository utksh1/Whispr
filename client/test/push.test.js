import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disablePush, enablePush } from "../src/lib/whispr/push";

// A 65-byte uncompressed-point-shaped key whose base64url form includes "-" and "_".
const keyBytes = () => Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : 250 - i * 3) & 0xff);
const SERVER_KEY = Buffer.from(keyBytes()).toString("base64url");
const json = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });

function fakeBrowser({ existing = null } = {}) {
  const fresh = { endpoint: "https://fcm.googleapis.com/fcm/send/new", options: { applicationServerKey: keyBytes().buffer },
    unsubscribe: vi.fn().mockResolvedValue(true) };
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValue(existing),
    subscribe: vi.fn().mockResolvedValue(fresh),
  };
  const registration = { pushManager };
  const serviceWorker = { register: vi.fn().mockResolvedValue(registration), ready: Promise.resolve(registration),
    getRegistration: vi.fn().mockResolvedValue(registration) };
  vi.stubGlobal("window", { PushManager: class {}, Notification: class {} });
  vi.stubGlobal("navigator", { serviceWorker });
  vi.stubGlobal("Notification", { permission: "granted" });
  return { pushManager, serviceWorker, fresh };
}

describe("background push", () => {
  let fetch;
  beforeEach(() => {
    fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("does nothing when the server has push turned off", async () => {
    const { serviceWorker } = fakeBrowser();
    fetch.mockResolvedValueOnce(json({ enabled: false }));
    expect(await enablePush()).toBe("unavailable");
    expect(serviceWorker.register).not.toHaveBeenCalled();
  });

  it("reports unsupported without permission or browser support", async () => {
    fakeBrowser();
    vi.stubGlobal("Notification", { permission: "default" });
    expect(await enablePush()).toBe("unsupported");
    vi.stubGlobal("navigator", {});
    expect(await enablePush()).toBe("unsupported");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("subscribes with the server key and registers only the endpoint", async () => {
    const { pushManager, serviceWorker } = fakeBrowser();
    fetch.mockResolvedValueOnce(json({ enabled: true, publicKey: SERVER_KEY })).mockResolvedValueOnce(json({ subscribed: true }));
    expect(await enablePush()).toBe("on");
    expect(serviceWorker.register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" });
    expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: keyBytes() });
    const [url, init] = fetch.mock.calls[1];
    expect(url).toMatch(/\/v1\/devices\/self\/push$/);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ endpoint: "https://fcm.googleapis.com/fcm/send/new" });
  });

  it("replaces a subscription made under an older server key", async () => {
    const stale = { endpoint: "https://fcm.googleapis.com/fcm/send/old", options: { applicationServerKey: new Uint8Array(65).buffer },
      unsubscribe: vi.fn().mockResolvedValue(true) };
    const { pushManager } = fakeBrowser({ existing: stale });
    fetch.mockResolvedValueOnce(json({ enabled: true, publicKey: SERVER_KEY })).mockResolvedValueOnce(json({ subscribed: true }));
    expect(await enablePush()).toBe("on");
    expect(stale.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
    expect(JSON.parse(fetch.mock.calls[1][1].body).endpoint).toBe("https://fcm.googleapis.com/fcm/send/new");
  });

  it("reports a failure instead of throwing when the server is unreachable", async () => {
    fakeBrowser();
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    expect(await enablePush()).toBe("failed");
  });

  it("turning alerts off while subscribing still ends unsubscribed", async () => {
    let releaseSettings;
    const { fresh } = fakeBrowser();
    fetch.mockImplementationOnce(() => new Promise(resolve => { releaseSettings = resolve; }))
      .mockResolvedValueOnce(json({ subscribed: true }))
      .mockResolvedValueOnce(json(null, 204));
    const enabling = enablePush();
    const disabling = disablePush();
    await vi.waitFor(() => expect(releaseSettings).toBeTypeOf("function"));
    releaseSettings(json({ enabled: true, publicKey: SERVER_KEY }));
    expect(await enabling).toBe("on");
    expect(await disabling).toBe(true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "PUT", "DELETE"]);
    // The DELETE ran strictly after the PUT, so the server ends with no subscription for this device.
    expect(fresh.unsubscribe).not.toHaveBeenCalled();
  });

  it("unsubscribes locally and tells the server", async () => {
    const existing = { endpoint: "https://fcm.googleapis.com/fcm/send/x", options: {}, unsubscribe: vi.fn().mockResolvedValue(true) };
    fakeBrowser({ existing });
    fetch.mockResolvedValueOnce(json(null, 204));
    expect(await disablePush()).toBe(true);
    expect(existing.unsubscribe).toHaveBeenCalled();
    expect(fetch.mock.calls[0][1].method).toBe("DELETE");
  });
});
