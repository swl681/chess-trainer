import type { StoredGame } from '../game'
import type { GameStore, MistakeDetailFields, StoredMistake } from '../store'
import { createYielder } from '../yieldToPage'
import { mistakeDetails, type Classifier } from './mistakeDetails'

/**
 * Version of the rules behind the stored labels, phases and clocks. Raise it
 * when the classifier's rules change, and every stored mistake is worked out
 * again on the next visit.
 */
export const DETAILS_VERSION = '1'

/** The setting that records which version the stored mistakes were made with. */
export const DETAILS_SETTING = 'mistakeDetailsVersion'

/**
 * The setting that records how far an unfinished run got, as JSON:
 * `{ version, after }`, where `after` is the id of the last mistake done.
 */
export const PROGRESS_SETTING = 'mistakeDetailsProgress'

/** Name of the lock that keeps two tabs from doing the same work at once. */
const LOCK_NAME = 'chess-trainer-mistake-details'

/** How many mistakes are read and saved at a time. */
const BATCH = 25

export interface BackfillOptions {
  /** Labels each move. Mistakes get no labels when absent. */
  classify?: Classifier
  /** Stops the run. What was done so far is saved and the next run continues from there. */
  signal?: AbortSignal
  /** Called after each saved batch with the number of mistakes gone through in this run. */
  onProgress?: (processed: number) => void
  /** How many mistakes are read and saved at a time. Default 25. */
  batch?: number
  /** Gives the page a turn during the work. Default: after every 40 ms of work. */
  pause?: () => Promise<void>
}

export interface BackfillResult {
  /** Mistakes rewritten in this run. */
  rewritten: number
  /** Whether all stored mistakes are now up to date. False when the run was stopped. */
  completed: boolean
}

/** The part of the Web Locks API that is used here. */
interface Locks {
  request<T>(name: string, options: { signal?: AbortSignal }, callback: () => Promise<T>): Promise<T>
}

/**
 * Whether stored mistakes are still waiting to be brought up to date, so
 * that their labels and phases cannot be trusted yet.
 */
export async function mistakeDetailsPending(store: GameStore): Promise<boolean> {
  if ((await store.getSetting(DETAILS_SETTING)) === DETAILS_VERSION) return false
  return (await store.listMistakesAfter(undefined, 1)).length > 0
}

async function resumePoint(store: GameStore): Promise<string | undefined> {
  try {
    const saved = JSON.parse((await store.getSetting(PROGRESS_SETTING)) ?? 'null') as unknown
    if (typeof saved !== 'object' || saved === null) return undefined
    const { version, after } = saved as { version?: unknown; after?: unknown }
    return version === DETAILS_VERSION && typeof after === 'string' ? after : undefined
  } catch {
    return undefined
  }
}

async function run(store: GameStore, options: BackfillOptions): Promise<BackfillResult> {
  const { classify, signal, onProgress, batch = BATCH, pause = createYielder() } = options
  let rewritten = 0
  let processed = 0
  if (signal?.aborted) return { rewritten, completed: false }
  // Another tab may have finished the work while this one waited its turn.
  if ((await store.getSetting(DETAILS_SETTING)) === DETAILS_VERSION) return { rewritten, completed: true }

  let after = await resumePoint(store)
  const games = new Map<string, StoredGame | undefined>()
  for (;;) {
    if (signal?.aborted) return { rewritten, completed: false }
    const mistakes = await store.listMistakesAfter(after, batch)
    if (mistakes.length === 0) break

    const updates: { expected: StoredMistake; details: MistakeDetailFields }[] = []
    let stopped = false
    for (const mistake of mistakes) {
      await pause()
      if (signal?.aborted) {
        stopped = true
        break
      }
      if (!games.has(mistake.gameId)) {
        // Only the game being worked on is kept, so memory use stays flat.
        games.clear()
        games.set(mistake.gameId, await store.getGame(mistake.gameId))
      }
      const game = games.get(mistake.gameId)
      if (game) updates.push({ expected: mistake, details: mistakeDetails(game, mistake, classify) })
      after = mistake.id
      processed++
    }

    // Also when stopped: what was worked out is saved, with the place to
    // continue from, so no run starts from the beginning again.
    rewritten += await store.saveMistakeDetails(updates)
    if (after !== undefined) {
      await store.setSetting(PROGRESS_SETTING, JSON.stringify({ version: DETAILS_VERSION, after }))
    }
    onProgress?.(processed)
    if (stopped) return { rewritten, completed: false }
  }

  await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
  await store.deleteSetting(PROGRESS_SETTING)
  return { rewritten, completed: true }
}

/**
 * Brings stored mistakes up to date with the current classifier: recomputes
 * the labels, the game phase and the clock of every stored mistake from the
 * mistake record and its stored game. No engine is needed.
 *
 * It runs once: when it has gone through all mistakes it records
 * `DETAILS_VERSION` in the settings, and later calls return at once.
 *
 * The run can be stopped with the signal or by closing the page. After every
 * batch, and when stopped, it records how far it got, and the next run
 * continues from there. Completion is recorded only by a run that reached
 * the end.
 *
 * A mistake whose game is no longer stored is left as it is. So is a mistake
 * that changed while its details were being worked out (see
 * `GameStore.saveMistakeDetails`): its new record already has current details.
 *
 * Classifying a move takes tens of milliseconds. The work is done outside any
 * database transaction, in small batches, and the page gets a turn after
 * every 40 ms of it.
 *
 * Only one tab works at a time, where the browser has the Web Locks API. A
 * second tab waits for the first, then finds the work done and returns with
 * `completed: true`. Without that API the run is not guarded: two tabs would
 * do the same work twice, with the same result.
 */
export async function backfillMistakeDetails(store: GameStore, options: BackfillOptions = {}): Promise<BackfillResult> {
  const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks
  if (!locks) return run(store, options)
  try {
    return await locks.request(LOCK_NAME, options.signal ? { signal: options.signal } : {}, () => run(store, options))
  } catch (error) {
    // Stopped while waiting for the other tab.
    if (options.signal?.aborted) return { rewritten: 0, completed: false }
    throw error
  }
}
