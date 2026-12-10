/**
 * Browser-level preferences. Only non-secret flags live in localStorage; message content never does.
 */
import { disablePush, enablePush } from "./push";

const NOTIFY_KEY = "whispr.notifications";

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window;

function readFlag() {
  try { return localStorage.getItem(NOTIFY_KEY) === "on"; } catch { return false; }
}

function writeFlag(on) {
  try {
    if (on) localStorage.setItem(NOTIFY_KEY, "on");
    else localStorage.removeItem(NOTIFY_KEY);
  } catch {
    // Storage can be unavailable (for example, blocked by the browser); the flag then stays off.
  }
}

/** "unsupported" | "blocked" | "on" | "off" */
export function notificationState() {
  if (!notificationsSupported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return readFlag() && Notification.permission === "granted" ? "on" : "off";
}

/**
 * Turns alerts on (asking the browser for permission) or off, including background wake-ups.
 * Returns { state, background }: background is enablePush()'s result, or "off".
 */
export async function setNotifications(on) {
  if (!on || !notificationsSupported()) {
    writeFlag(false);
    await disablePush();
    return { state: notificationState(), background: "off" };
  }
  const permission = await Notification.requestPermission();
  writeFlag(permission === "granted");
  const background = permission === "granted" ? await enablePush() : "off";
  return { state: notificationState(), background };
}

/**
 * Shows one content-free alert while the tab is in the background. The alert names the sender only;
 * message text is never passed to the operating system's notification centre.
 */
export function notifyNewMessages(senderNames) {
  if (!senderNames.length) return;
  const unique = [...new Set(senderNames)];
  const body = unique.length === 1 ? `New message from ${unique[0]}` : `New messages from ${unique.length} people`;
  showAlert({ body, tag: "whispr-new-message", renotify: true });
}

/** Alerts a backgrounded tab to a ringing call, naming the caller only. */
export function notifyIncomingCall(callerName) {
  showAlert({ body: `Incoming call from ${callerName}`, tag: "whispr-call", renotify: true, requireInteraction: true });
}

function showAlert(options) {
  if (notificationState() !== "on" || document.visibilityState === "visible") return;
  try {
    const alert = new Notification("Whispr", options);
    alert.onclick = () => { window.focus(); alert.close(); };
  } catch {
    // Android browsers allow notifications only from a service worker; use it when registered.
    navigator.serviceWorker?.getRegistration("/")
      .then(registration => registration?.showNotification("Whispr", options))
      .catch(() => {});
  }
}
