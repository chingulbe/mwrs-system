self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", event => {
  const message = event.data;
  if (!message || message.type !== "MWRS_SHOW_NOTIFICATION") return;

  const brand = "Mangao's Water Refilling Station";
  const title = String(message.title || "Notification").trim();
  const suffix = title.toLowerCase().startsWith(brand.toLowerCase())
    ? title.slice(brand.length).replace(/^[\s•·:–—-]+/, "").trim()
    : title;
  const brandedTitle = suffix ? `${brand} • ${suffix}` : brand;
  const replyPort = event.ports && event.ports[0];

  event.waitUntil(self.registration.showNotification(brandedTitle, message.options || {})
    .then(() => {
      if (replyPort) replyPort.postMessage({ shown: true });
    })
    .catch(error => {
      console.error("Service worker notification could not be displayed.", error);
      if (replyPort) replyPort.postMessage({ shown: false });
    }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const requestedUrl = event.notification.data && event.notification.data.url
    ? event.notification.data.url
    : "/home.html";
  const target = new URL(requestedUrl, self.location.origin);
  if (target.origin !== self.location.origin) target.href = new URL("/home.html", self.location.origin).href;

  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async clients => {
    const samePortal = clients.find(client => new URL(client.url).pathname === target.pathname);
    const existing = samePortal || clients.find(client => new URL(client.url).origin === self.location.origin);
    if (existing) {
      if (existing.url !== target.href && typeof existing.navigate === "function") await existing.navigate(target.href);
      return existing.focus();
    }
    return self.clients.openWindow(target.href);
  }));
});
