/**
 * The service worker: it keeps a copy of the app, so that the app starts and
 * trains without a connection. The build writes it to `sw.js` next to
 * index.html and puts the list of files in place of `__BUILD__` (see
 * build/serviceWorker.ts). Its rules, and the way to get rid of it, are in
 * docs/PLAN.md.
 */

/**
 * `version` names the build. `shell` has the files the app needs to start and
 * `engine` those of the chess engine: each a path below the scope, with the
 * SHA-256 of the file. The page itself is "./".
 */
const { version, shell, engine } = __BUILD__

/** How long a page load waits for the network before the kept copy is used, in milliseconds. */
const NAVIGATION_TIMEOUT_MS = 3000

const scope = new URL(self.registration.scope)
// The origin is shared with other pages of the same user, and so are its caches.
const PREFIX = `chess-trainer:${scope.pathname}:`
/** One cache for each build, filled as a whole while the worker is installed and never changed after that. */
const SHELL_CACHE = `${PREFIX}shell:${version}`
/** Shared by the builds: the names of these files change with their content. */
const ENGINE_CACHE = `${PREFIX}engine`

const absolute = (path) => new URL(path, scope).href

async function sha256(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Whether the response is exactly the file of this build, and not one of another build or an error page. */
async function isFile(response, hash) {
  return response.ok && !response.redirected && (await sha256(await response.clone().arrayBuffer())) === hash
}

/** Downloads a file past the browser's own cache, which may hold an old one, and checks it. */
async function download(path, hash) {
  const response = await fetch(absolute(path), { cache: 'no-cache' })
  if (!(await isFile(response, hash))) throw new Error(`Not the file of this build: ${path}`)
  return response
}

/**
 * Downloads the files of the app that are not kept yet. Usually that is all of
 * them, but the browser can take something away, and a build can come back
 * after another one. Nothing that is kept is ever touched: it was checked when
 * it came, and it may be all there is without a connection.
 */
async function fillShell() {
  const files = await Promise.all(
    Object.entries(shell).map(async ([path, hash]) =>
      (await kept(path, SHELL_CACHE)) ? null : [path, await download(path, hash)],
    ),
  )
  const cache = await caches.open(SHELL_CACHE)
  await Promise.all(files.map((file) => file && cache.put(absolute(file[0]), file[1])))
}

/**
 * Keeps the whole app. A failure ends the install, and the worker before this
 * one stays. Then the cache goes too, but only when this install made it.
 */
async function install() {
  const existed = await caches.has(SHELL_CACHE)
  try {
    await fillShell()
  } catch (error) {
    if (!existed) await caches.delete(SHELL_CACHE).catch(() => {})
    throw error
  }
}

/** Downloads the engine files that are not kept yet. */
async function keepEngine() {
  const cache = await caches.open(ENGINE_CACHE)
  for (const [path, hash] of Object.entries(engine)) {
    if (!(await cache.match(absolute(path)))) await cache.put(absolute(path), await download(path, hash))
  }
}

/**
 * Deletes what earlier builds left behind. Only when no window but `allowed`
 * is open: one could still run an earlier build and need its files, which the
 * server no longer has. And not while a later build is on its way in, whose
 * files would be taken for old ones.
 */
async function cleanUp(allowed) {
  if (self.registration.installing || self.registration.waiting) return
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  if (windows.some((client) => client.id !== allowed && client.url.startsWith(scope.href))) return
  for (const name of await caches.keys()) {
    if (name.startsWith(PREFIX) && name !== SHELL_CACHE && name !== ENGINE_CACHE) await caches.delete(name)
  }
  const cache = await caches.open(ENGINE_CACHE)
  const wanted = new Set(Object.keys(engine).map(absolute))
  for (const request of await cache.keys()) if (!wanted.has(request.url)) await cache.delete(request)
}

/** A kept file, or undefined. A cache that does not work counts as empty. */
async function kept(path, cacheName) {
  try {
    // Without a name every cache is searched: a window of an earlier build may ask for its own files.
    return await caches.match(absolute(path), { cacheName, ignoreVary: true })
  } catch {
    return undefined
  }
}

/**
 * A page load goes to the network first, so a new build is seen at once, and
 * asks the server even when the browser holds a copy that counts as fresh:
 * that one could name files that are gone. The page is never written to the
 * cache here: the kept page and the kept files are always of one build.
 */
async function loadPage(url) {
  // By its address: for the request of a page load itself, Chromium does not heed "no-cache".
  const network = fetch(url, { cache: 'no-cache', redirect: 'manual' })
  const usable = network.then(
    (response) => (response.ok || response.type === 'opaqueredirect' ? response : null),
    () => null,
  )
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS))
  return (await Promise.race([usable, timeout])) ?? (await kept('./', SHELL_CACHE)) ?? network
}

/**
 * A worker takes its own address from the answer, and there the part after
 * the # is missing, in which the engine is told where its other file is. An
 * answer without an address leaves the worker the one that was asked for.
 */
function forWorker(response) {
  return new Response(response.body, { status: response.status, headers: response.headers })
}

/** Any other file of the app: the kept copy, else the network. */
async function loadFile(event, path) {
  const response = await findFile(event, path)
  return event.request.destination === 'worker' ? forWorker(response) : response
}

/** Whether the answer can be a file of the app. An error page or the sign-in page of a public network cannot. */
function isUsable(response) {
  return response.ok && !(response.headers.get('content-type') ?? '').includes('text/html')
}

/**
 * The same answer as a failure that nobody keeps. A tab holds on to a web page
 * that came with status 200 in place of its script, and would not ask again.
 */
function asFailure(response) {
  return new Response(response.body, {
    status: response.ok ? 502 : response.status,
    headers: { 'content-type': response.headers.get('content-type') ?? 'text/plain', 'cache-control': 'no-store' },
  })
}

async function findFile(event, path) {
  // The names in assets/ change with the content, so there every cache will do.
  const cacheName = path.startsWith('assets/') ? undefined : SHELL_CACHE
  const copy = await kept(path, cacheName)
  if (copy) return copy
  let response = await fetch(event.request)
  if (!isUsable(response)) {
    // The browser may hold this answer for ten minutes, long after the server
    // is well again, and a page without its script stays blank.
    const again = await fetch(absolute(path), { cache: 'reload' }).catch(() => null)
    if (again && isUsable(again)) response = again
    else return (await kept(path, cacheName)) ?? asFailure(response)
  }
  if (Object.hasOwn(engine, path)) {
    const second = response.clone()
    event.waitUntil(
      isFile(second, engine[path])
        .then(async (whole) => {
          if (whole) await (await caches.open(ENGINE_CACHE)).put(absolute(path), second)
        })
        .catch(() => {}),
    )
  }
  return response
}

self.addEventListener('install', (event) => event.waitUntil(install()))

// Reached at once by the first worker. A later one waits until no window is
// open, or until a window asks for it: see `message`.
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), cleanUp().catch(() => {})]))
})

self.addEventListener('message', (event) => {
  const { type } = event.data ?? {}
  if (type === 'version') event.ports[0]?.postMessage(version)
  if (type === 'activate') event.waitUntil(self.skipWaiting())
  // A window runs. It is of this build when the versions are the same.
  if (type === 'running' && event.data.version === version) {
    const work = [cleanUp(event.source?.id), fillShell()]
    if (event.data.keepEngine) work.push(keepEngine())
    event.waitUntil(Promise.all(work.map((each) => each.catch(() => {}))))
  }
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  // Everything else, lichess.org above all, goes its way as if there was no worker.
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return
  const path = url.pathname.slice(scope.pathname.length)
  if (request.mode === 'navigate') {
    if (path === '' || path === 'index.html') event.respondWith(loadPage(url.href))
  } else if (path.startsWith('assets/') || Object.hasOwn(shell, path)) {
    event.respondWith(loadFile(event, path))
  }
})
