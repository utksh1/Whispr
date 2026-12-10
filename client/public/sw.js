// Whispr service worker: background wake-ups only. Pushes carry no data (the server never sees
// message content), so the alert is generic; opening Whispr fetches and decrypts the messages.
const ALERT_TAG = "whispr-new-message";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification("Whispr", {
    body: "You have new messages",
    tag: ALERT_TAG,
    renotify: true,
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).pathname.startsWith("/app"));
    if (open) return open.focus();
    return self.clients.openWindow("/app");
  })());
});
