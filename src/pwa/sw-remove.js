/**
 * The way out: a service worker that takes the place of the one in sw.js,
 * deletes everything it kept and then removes itself. Published by a build
 * with SERVICE_WORKER=remove, see docs/PLAN.md.
 */
const PREFIX = `chess-trainer:${new URL(self.registration.scope).pathname}:`

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith(PREFIX)) await caches.delete(name)
      await self.registration.unregister()
    })(),
  )
})
