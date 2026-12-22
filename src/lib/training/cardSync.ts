/**
 * Keeps the review cards in step with the drills that can be built from the
 * stored games: a drill without a card gets a new one, a card without a drill
 * is deleted, and every other card is left exactly as it is.
 */
import { DETAILS_SETTING } from '../analysis/backfill'
import type { GameStore } from '../store'
import { createYielder } from '../yieldToPage'
import { buildDrills } from './drills'
import { newCard } from './scheduler'
import type { ReviewCard } from './types'

/**
 * Version of the rules by which drills are built. Raise it when
 * `buildDrills` changes what it builds, and every game is gone through again.
 */
export const SYNC_VERSION = '1'

/**
 * The setting that records which games were gone through, as JSON:
 * `{ stamp, games }`, where `games` maps a game id to the state of the game
 * at that time. A game whose state is unchanged is skipped by the next run.
 */
export const SYNC_SETTING = 'cardSync'

/** After this many games with drills built, the progress so far is saved. */
const SAVE_EVERY = 25

export interface SyncOptions {
  /** Stops the run between two games. What was done so far is kept. */
  signal?: AbortSignal
  /** The clock, in milliseconds since the epoch. Default `Date.now`. */
  now?: () => number
  /** Gives the page a turn during the work. Default: after every 40 ms of work. */
  pause?: () => Promise<void>
  /** Called when the run begins, which is later than the call when another run is under way. */
  onStart?: () => void
}

export interface SyncResult {
  /** False when the run was stopped before every game was gone through. */
  completed: boolean
  /** Stored games seen in this run. */
  games: number
  /** Games with a usable analysis and a known user colour: the ones drills come from. */
  trainable: number
  /** Games with a usable analysis whose user colour is not known. */
  unknownSide: number
  /** Cards created in this run. */
  created: number
  /** Cards deleted in this run. */
  deleted: number
}

interface Progress {
  stamp: string
  games: Record<string, string>
}

/** The runs of one store: the last one started, and one that still waits. */
interface Slot {
  tail: Promise<unknown>
  waiting?: { run: Promise<SyncResult>; options: SyncOptions }
}

const slots = new WeakMap<GameStore, Slot>()

/**
 * Brings the review cards of `store` in step with its games.
 *
 * For every stored game that has an analysis without an error and a known
 * user colour, the drills are built with `buildDrills`. A drill without a
 * card gets a `newCard`, due at once. A card of that game without a drill is
 * deleted. Cards that match a drill are not read or written, so their review
 * state is safe. Cards of every other game (not stored any more, not
 * analysed, or without a user colour) are deleted as well, at the end of a
 * run that was not stopped.
 *
 * The work is cheap to repeat and can be stopped at any time. Each game is
 * finished on its own, and the games gone through are recorded in the
 * setting `SYNC_SETTING`. A later run skips a game whose analysis time and
 * user colour are the same as recorded. Every game is gone through again
 * when `SYNC_VERSION` or the version of the mistake labels changes.
 *
 * Runs on the same store never overlap. A call made while another run is
 * under way starts a new run after it, because the games may have changed in
 * between, and calls made before that new run starts share it. A shared
 * run uses the options of the latest call, so a caller that has gone away
 * (its signal aborted) does not stop the run for the caller that replaced it.
 *
 * Two tabs can still run at the same time. Both would then create the same
 * new cards, which does no harm unless one of them is answered in the
 * fraction of a second between the two writes.
 */
export function syncCards(store: GameStore, options: SyncOptions = {}): Promise<SyncResult> {
  let slot = slots.get(store)
  if (!slot) {
    slot = { tail: Promise.resolve() }
    slots.set(store, slot)
  }
  if (slot.waiting) {
    slot.waiting.options = options
    return slot.waiting.run
  }
  const mine = slot
  const next = mine.tail.then(() => {
    const latest = mine.waiting?.options ?? options
    mine.waiting = undefined
    return run(store, latest)
  })
  mine.waiting = { run: next, options }
  mine.tail = next.catch(() => {})
  return next
}

async function readProgress(store: GameStore, stamp: string): Promise<Record<string, string>> {
  try {
    const saved = JSON.parse((await store.getSetting(SYNC_SETTING)) ?? 'null') as Partial<Progress> | null
    if (!saved || saved.stamp !== stamp || typeof saved.games !== 'object' || saved.games === null) return {}
    return saved.games
  } catch {
    return {}
  }
}

async function run(store: GameStore, options: SyncOptions): Promise<SyncResult> {
  const { signal, now = Date.now, pause = createYielder() } = options
  const result: SyncResult = { completed: false, games: 0, trainable: 0, unknownSide: 0, created: 0, deleted: 0 }
  options.onStart?.()
  if (signal?.aborted) return result

  const stamp = `${SYNC_VERSION}|${(await store.getSetting(DETAILS_SETTING)) ?? ''}`
  const before = await readProgress(store, stamp)
  const games = await store.listGames()
  const cardIds = new Map<string, string[]>()
  for (const card of await store.listCards()) {
    const ids = cardIds.get(card.gameId)
    if (ids) ids.push(card.id)
    else cardIds.set(card.gameId, [card.id])
  }

  const done: Record<string, string> = {}
  const trainable = new Set<string>()
  let built = 0
  let stopped = false
  for (const game of games) {
    if (signal?.aborted) {
      stopped = true
      break
    }
    result.games++
    const analysis = await store.getAnalysis(game.id)
    if (!analysis || analysis.error !== undefined) continue
    if (game.userColor === undefined) {
      result.unknownSide++
      continue
    }
    trainable.add(game.id)
    result.trainable++
    const state = `${analysis.analysedAt}|${game.userColor}`
    if (before[game.id] === state) {
      done[game.id] = state
      continue
    }

    const drills = buildDrills(game, analysis, await store.listGameMistakes(game.id))
    const wanted = new Set(drills.map((drill) => drill.id))
    const existing = cardIds.get(game.id) ?? []
    const have = new Set(existing)
    const orphans = existing.filter((id) => !wanted.has(id))
    await store.deleteCards(orphans)
    result.deleted += orphans.length

    const fresh: ReviewCard[] = []
    const time = now()
    for (const drill of drills) {
      // Looked up again just before writing, so a card another tab has made
      // and perhaps already answered is not overwritten.
      if (!have.has(drill.id) && !(await store.getCard(drill.id))) fresh.push(newCard(drill, time))
    }
    if (fresh.length > 0) await store.putCards(fresh)
    result.created += fresh.length

    done[game.id] = state
    if (++built % SAVE_EVERY === 0) await saveProgress(store, { stamp, games: { ...before, ...done } })
    await pause()
  }

  if (stopped) {
    await saveProgress(store, { stamp, games: { ...before, ...done } })
    return result
  }
  // Cards of games that give no drills at all any more.
  for (const [gameId, ids] of cardIds) {
    if (trainable.has(gameId)) continue
    await store.deleteCards(ids)
    result.deleted += ids.length
  }
  await saveProgress(store, { stamp, games: done })
  result.completed = true
  return result
}

async function saveProgress(store: GameStore, progress: Progress): Promise<void> {
  await store.setSetting(SYNC_SETTING, JSON.stringify(progress))
}
