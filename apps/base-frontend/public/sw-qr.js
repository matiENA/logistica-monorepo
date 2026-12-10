// Minimal Service Worker for Flowsite Campo QR (Standalone PWA + Push-ready lifecycle)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
