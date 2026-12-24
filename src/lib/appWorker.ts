/**
 * The page's side of the service worker (src/pwa/sw.js): registers it, and
 * finds out when a new version of the app is ready.
 */

/** How long after its start the page has the engine kept for offline use, in milliseconds. */
export const KEEP_ENGINE_AFTER_MS = 5000
/** An app that stays open looks for a new version at most this often, in milliseconds. */
export const CHECK_EVERY_MS = 60 * 60 * 1000
/** How long a worker may take to say its version. The one that removes itself never does. */
const ANSWER_MS = 2000
/** How long to wait for a new worker to take over before the page is reloaded all the same. */
const TAKE_OVER_MS = 3000

/** What `runAppWorker` works with. */
export interface AppWorkerOptions {
  container: ServiceWorkerContainer
  /** The version of the build the page is from. */
  version: string
  /**
   * Called with true when a version other than that of this page is ready to
   * be used, and with false when the version of this page has taken over.
   */
  onUpdate: (ready: boolean) => void
  /** Reloads the page. */
  reload: () => void
  /** False when the user asked the browser to save data: the engine is then kept only once it was used. */
  keepEngine?: boolean
}

/** See `runAppWorker`. */
export interface AppWorker {
  /** Changes to the new version: lets its worker take over, then reloads the page. */
  update(): void
  /** Stops listening. The worker itself stays. */
  stop(): void
}

/** The version of the build this page is from, or null for a page that has no service worker. */
export function pageVersion(): string | null {
  return document.querySelector<HTMLMetaElement>('meta[name="app-version"]')?.content || null
}

function versionOf(worker: ServiceWorker): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => done(null), ANSWER_MS)
    const done = (version: string | null) => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(version)
    }
    channel.port1.onmessage = (event) => done(typeof event.data === 'string' ? event.data : null)
    worker.postMessage({ type: 'version' }, [channel.port2])
  })
}

/**
 * Registers the service worker and watches it. Nothing here ever reloads the
 * page unasked: an analysis or a drill may be under way. The app works the
 * same when any of this fails.
 *
 * A page load comes from the network when there is one, so the page is often
 * newer than the worker that runs. The new worker is then of the same version
 * as the page and takes over without a question.
 */
export function runAppWorker({ container, version, onUpdate, reload, keepEngine = true }: AppWorkerOptions): AppWorker {
  let stopped = false
  let updating = false
  let registration: ServiceWorkerRegistration | undefined
  let checkedAt = Date.now()
  let engineSoon = false

  /** Tells the active worker that a page of this version runs, so it can tidy up. */
  const report = () => {
    const worker = container.controller ?? registration?.active
    worker?.postMessage({ type: 'running', version, keepEngine: keepEngine && engineSoon })
  }

  /** Judges the worker that waits, unless a later one is on its way in and will take its place. */
  const lookAtWaiting = async () => {
    const worker = registration?.waiting
    if (!worker || registration?.installing) return
    const found = await versionOf(worker)
    if (stopped || found === null || registration?.installing || worker !== registration?.waiting) return
    if (found === version) worker.postMessage({ type: 'activate' })
    else onUpdate(true)
  }

  const onFound = () => {
    const worker = registration?.installing
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed') void lookAtWaiting()
    })
  }

  const lookAtController = async () => {
    const worker = container.controller
    if (!worker) return
    const found = await versionOf(worker)
    if (stopped || found === null || worker !== container.controller) return
    onUpdate(found !== version)
    if (found === version) void lookAtWaiting()
  }

  const onTakeOver = () => {
    if (updating) {
      reload()
      return
    }
    // Another window changed to the new version, or the worker of this version took over.
    void lookAtController()
    report()
  }

  const onVisible = () => {
    if (document.visibilityState !== 'visible' || Date.now() - checkedAt < CHECK_EVERY_MS) return
    checkedAt = Date.now()
    registration?.update().catch(() => {})
  }

  const timer = setTimeout(() => {
    engineSoon = true
    report()
  }, KEEP_ENGINE_AFTER_MS)

  container.addEventListener('controllerchange', onTakeOver)
  document.addEventListener('visibilitychange', onVisible)
  container
    // Asks the server for the worker every time, past the ten minutes that GitHub Pages lets files be kept.
    .register(new URL('sw.js', document.baseURI), { updateViaCache: 'none' })
    .then((found) => {
      if (stopped) return
      registration = found
      found.addEventListener('updatefound', onFound)
      onFound()
      report()
      // This page can be newer than the worker that waits. So the server is
      // asked first whether there is a later one.
      return found.update().then(lookAtWaiting, lookAtWaiting)
    })
    .catch(() => {
      // Without a worker the app only needs the connection to start.
    })

  return {
    update() {
      const waiting = registration?.waiting
      if (!waiting) {
        reload()
        return
      }
      updating = true
      waiting.postMessage({ type: 'activate' })
      setTimeout(reload, TAKE_OVER_MS)
    },
    stop() {
      stopped = true
      clearTimeout(timer)
      container.removeEventListener('controllerchange', onTakeOver)
      document.removeEventListener('visibilitychange', onVisible)
      registration?.removeEventListener('updatefound', onFound)
    },
  }
}
