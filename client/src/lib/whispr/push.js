/**
 * Background wake-ups (Web Push). The server pushes an empty message when mail waits for this
 * device; the service worker (public/sw.js) shows a generic alert. No content or sender name is
 * ever sent through the browser vendor's push service.
 */
import { apiRequest, signOut } from "./api";

const WORKER_URL = "/sw.js";

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function base64UrlBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

function sameBytes(buffer, bytes) {
  if (!buffer) return false;
  const view = new Uint8Array(buffer);
  return view.length === bytes.length && view.every((byte, i) => byte === bytes[i]);
}

// Subscribe and unsubscribe run one at a time, in call order, so turning alerts off while a
// subscription is still being set up cannot end with the browser subscribed.
let queue = Promise.resolve();
function inOrder(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/**
 * Subscribes this browser and registers the endpoint for this device. Safe to call repeatedly: it
 * re-sends the current endpoint, which repairs a subscription the browser rotated.
 * Returns "on" | "unsupported" | "unavailable" (server has push off) | "failed".
 */
export const enablePush = () => inOrder(subscribe);

async function subscribe() {
  if (!pushSupported() || Notification.permission !== "granted") return "unsupported";
  try {
    const settings = await apiRequest("/v1/push");
    if (!settings?.enabled) return "unavailable";
    const registration = await navigator.serviceWorker.register(WORKER_URL, { scope: "/", updateViaCache: "none" });
    await navigator.serviceWorker.ready;
    const key = base64UrlBytes(settings.publicKey);
    let subscription = await registration.pushManager.getSubscription();
    // A subscription made under an older server key can never receive pushes; replace it.
    if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await apiRequest("/v1/devices/self/push", { method: "PUT", body: { endpoint: subscription.endpoint } });
    return "on";
  } catch {
    return "failed";
  }
}

/** Stops background wake-ups for this browser. Returns false if the server could not be told. */
export const disablePush = () => inOrder(unsubscribe);

async function unsubscribe() {
  if (!pushSupported()) return true;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
  } catch {
    // The server-side removal below still stops the pushes.
  }
  try {
    await apiRequest("/v1/devices/self/push", { method: "DELETE" });
    return true;
  } catch {
    return false;
  }
}

/** Signs out after stopping wake-ups, so a signed-out browser is not alerted about new mail. */
export async function signOutOfBrowser() {
  const wasSubscribed = await hasSubscription();
  await disablePush();
  try {
    await signOut();
  } catch (error) {
    // Still signed in: put the alerts back the way they were.
    if (wasSubscribed) await enablePush();
    throw error;
  }
}

async function hasSubscription() {
  if (!pushSupported()) return false;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    return Boolean(await registration?.pushManager.getSubscription());
  } catch {
    return false;
  }
}
