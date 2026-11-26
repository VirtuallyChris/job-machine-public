/*
 * Job Machine's service worker. Its only job is notifications: it shows what
 * the server pushes (a strong new job, or the autopilot's summary) even when
 * the app is closed, and a tap opens the app on that job. It caches nothing,
 * so the app always loads fresh from the NAS. Served from /sw.js so it
 * covers the whole app.
 */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (_) {
    d = { body: event.data ? event.data.text() : "" };
  }
  // An iPhone drops a subscription whose push shows nothing, so every push shows, even with the app open.
  event.waitUntil(
    self.registration.showNotification(d.title || "Job Machine", {
      body: d.body || "",
      tag: d.tag || undefined,
      renotify: !!d.tag,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: d.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const ours = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (ours) {
        // The open app routes itself (app.js listens), so the job opens without a reload.
        ours.postMessage({ type: "open", url });
        try {
          await ours.focus();
        } catch (_) {
          /* already in front */
        }
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
