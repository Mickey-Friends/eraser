'use strict';
// Only job: catch a photo shared into the installed app and keep it on this device.
// Nothing else is intercepted or cached.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'POST' || new URL(e.request.url).searchParams.get('a') !== 'share') return;
  e.respondWith((async () => {
    try {
      const f = (await e.request.formData()).get('photo');
      if (f && f.size) {
        const c = await caches.open('shared');
        await c.put('shared-photo', new Response(f, {headers: {'Content-Type': f.type, 'X-Name': encodeURIComponent(f.name || 'photo.jpg'), 'X-At': String(Date.now())}}));
      }
    } catch (_) {}
    return Response.redirect('./', 303);
  })());
});
