/**
 * Long work on the main thread in small steps, so that it can be given up,
 * paused or spread out without knowing anything about the page.
 */
import { createYielder } from './yieldToPage'

/** Work that can be stopped after each `yield` and continued later. */
export type Work<T> = Generator<void, T, void>

/**
 * How long a stretch of work may run while the user is on the page, in
 * milliseconds. A step of a few milliseconds more still stays well under the
 * 50 ms at which a tap starts to feel late.
 */
export const SLICE_MS = 10

/** How often work that has to wait for the user looks whether it may go on, in milliseconds. */
const HOLD_MS = 50

/** Does all the work at once. */
export function runNow<T>(work: Work<T>): T {
  for (;;) {
    const step = work.next()
    if (step.done) return step.value
  }
}

/**
 * Work that is done once and shared: whoever asks for it goes on where it was
 * left, and gets the finished value from then on.
 */
export function shared<T>(make: () => Work<T>): () => Work<T> {
  let work: Work<T> | undefined
  let done: { value: T } | undefined
  return function* () {
    while (!done) {
      work ??= make()
      const step = work.next()
      if (step.done) done = { value: step.value }
      else yield
    }
    return done.value
  }
}

/** Does work that is short at once. Undefined when `budgetMs` was not enough: the work can then go on. */
export function tryNow<T>(work: Work<T>, budgetMs: number = SLICE_MS): { value: T } | undefined {
  const end = performance.now() + budgetMs
  do {
    const step = work.next()
    if (step.done) return { value: step.value }
  } while (performance.now() < end)
  return undefined
}

export interface SliceOptions {
  /** Stops the work for good. The promise then never settles. */
  signal?: AbortSignal
  /** While this says true no work is done, for example while a finger is on the board. */
  held?: () => boolean
}

/** Does the work in stretches of about `SLICE_MS`, with a turn for the page between them. */
export async function runInSlices<T>(work: Work<T>, { signal, held }: SliceOptions = {}): Promise<T> {
  const pause = createYielder(SLICE_MS)
  for (;;) {
    while (held?.() && !signal?.aborted) await new Promise((resolve) => setTimeout(resolve, HOLD_MS))
    if (signal?.aborted) return new Promise<T>(() => {})
    const step = work.next()
    if (step.done) return step.value
    await pause()
  }
}
