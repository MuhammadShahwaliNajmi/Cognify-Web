// The Concept Lab app was retired (2026-12-01). Phones that installed it still run
// its old service worker; this replacement deletes its caches, uninstalls itself
// and sends any open app window to the portal.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) await caches.delete(key);
      await self.registration.unregister();
      for (const client of await self.clients.matchAll({ type: "window" })) client.navigate("/portal/");
    })(),
  );
});
