/**
 * Decides when the numbers of the Progress screen are read again. Kept apart
 * from React so that its rules can be tested with a hand-made clock.
 */

/** The least time between two reads that follow changes of the data, in milliseconds. */
export const REFRESH_INTERVAL_MS = 2000

/** What a `Refresher` works with. */
export interface RefresherOptions<T> {
  /** Reads and works out the numbers. */
  load: () => Promise<T>
  /** Called with each result that is still wanted, in the order the reads were started. */
  onResult: (result: T) => void
  /** Called when a read fails. */
  onError: (error: unknown) => void
  /** Called with true when a read starts and with false when it has ended and none follows at once. */
  onBusy?: (busy: boolean) => void
  /** The least time between the starts of two reads that follow `invalidate`. `REFRESH_INTERVAL_MS` by default. */
  intervalMs?: number
  /** The current time in milliseconds. `Date.now` by default. */
  now?: () => number
  /** `setTimeout` by default. */
  setTimer?: (run: () => void, ms: number) => unknown
  /** `clearTimeout` by default. */
  clearTimer?: (timer: unknown) => void
}

/** See `createRefresher`. */
export interface Refresher {
  /** Tells whether the screen is shown. Showing it reads the numbers again, at once. */
  setActive(active: boolean): void
  /** The stored data changed. The numbers are read again when the screen is shown, not too often. */
  invalidate(): void
  /** Reads again now, or right after the read that is under way, whether anything changed or not. */
  refresh(): void
  /** Stops everything. A read that is under way is dropped when it ends. */
  dispose(): void
}

/**
 * Keeps the numbers of a screen up to date without reading more than needed:
 *
 * - Nothing is read while the screen is hidden. What changed meanwhile is
 *   read when the screen is shown again.
 * - Showing the screen always reads again, at once: an answer saved on the
 *   Train screen changes the numbers without any other sign.
 * - A change while the screen is shown is read at most once per
 *   `intervalMs`, counted from the start of the read before.
 * - One read runs at a time. A change during a read leads to one more read
 *   after it, so a result can never be overtaken by an older one.
 * - After `dispose` no result is passed on.
 */
export function createRefresher<T>(options: RefresherOptions<T>): Refresher {
  const intervalMs = options.intervalMs ?? REFRESH_INTERVAL_MS
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms))
  const clearTimer = options.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>))

  let active = false
  let disposed = false
  /** The numbers on the screen may be out of date. True until the first read. */
  let dirty = true
  /** The next read does not wait for the interval. */
  let urgent = false
  let loading = false
  let startedAt: number | undefined
  let timer: unknown
  let waiting = false

  const cancelTimer = () => {
    if (!waiting) return
    waiting = false
    clearTimer(timer)
  }

  const start = () => {
    cancelTimer()
    dirty = false
    urgent = false
    loading = true
    startedAt = now()
    options.onBusy?.(true)
    const finish = (pass: () => void) => {
      loading = false
      if (disposed) return
      pass()
      // A change that came in during the read is read next.
      schedule()
      if (!loading) options.onBusy?.(false)
    }
    options.load().then(
      (result) => finish(() => options.onResult(result)),
      (error: unknown) => finish(() => options.onError(error)),
    )
  }

  /** Starts a read, or sets the timer for one, when one is due. */
  function schedule(): void {
    if (disposed || loading) return
    if (!active || !dirty) return cancelTimer()
    const wait = urgent || startedAt === undefined ? 0 : startedAt + intervalMs - now()
    if (wait <= 0) return start()
    if (waiting) return
    waiting = true
    timer = setTimer(() => {
      waiting = false
      schedule()
    }, wait)
  }

  return {
    setActive(next) {
      if (disposed || next === active) return
      active = next
      if (active) {
        dirty = true
        urgent = true
      }
      schedule()
    },
    invalidate() {
      if (disposed) return
      dirty = true
      schedule()
    },
    refresh() {
      if (disposed) return
      dirty = true
      urgent = true
      schedule()
    },
    dispose() {
      disposed = true
      cancelTimer()
    },
  }
}
