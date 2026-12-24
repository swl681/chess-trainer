/**
 * Keeps the review cards in step with the drills that can be built from the
 * stored games: a drill without a card gets a new one, a card without a drill
 * is deleted, and every other card is left exactly as it is. A card that was
 * practised is deleted only when its question no longer holds.
 */
import { DETAILS_SETTING } from '../analysis/backfill'
import type { GameStore } from '../store'
import { createYielder } from '../yieldToPage'
import { buildDrills } from './drills'
import { newCard, practisedIds } from './scheduler'
import type { Drill } from './types'

/**
 * Version of the rules by which drills are built, and of the record below.
 * Raise it when `buildDrills` changes what it builds, and every game is gone
 * through again: cards of drills that no longer exist are deleted, and the
 * cards of the drills that still exist keep their progress.
 */
export const SYNC_VERSION = '6'

/**
 * The setting that records which games were gone through, as JSON:
 * `{ stamp, games }`. `stamp` names the versions of the rules. `games` maps
 * a game id to `{ m, c, a }`: the plies of its flagged moves, the ids of its
 * cards and the time of its analysis, all as they were when the game was gone
 * through.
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
  /** Builds the drills of one game. `buildDrills` by default. */
  build?: typeof buildDrills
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
  /** Games whose drills could not be built because of an error. Their cards are left alone. */
  failed: number
  /** Cards created in this run. */
  created: number
  /** Cards deleted in this run. */
  deleted: number
}

/** What was true of a game when it was last gone through. */
interface GameRecord {
  /** The plies of its flagged moves, in order, joined by commas. */
  m: string
  /** The ids of its cards, in order. */
  c: string[]
  /** When its analysis was made. Absent for an analysis made with earlier rules. */
  a?: number
}

interface Progress {
  stamp: string
  games: Record<string, GameRecord>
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
 * deleted. The drills of practised cards are built for as long as their
 * question holds (see `buildDrills`), so such a card is never lost to the
 * rules that pick which drills are worth having. Cards that match a drill are not read or written, so their review
 * state is safe. Cards of every other game (not stored any more, not
 * analysed, or without a user colour) are deleted as well, at the end of a
 * run that was not stopped.
 *
 * The work is cheap to repeat and can be stopped at any time. Each game is
 * finished on its own, and the games gone through are recorded in the
 * setting `SYNC_SETTING`. A later run reads only the keys of the stored
 * records (`GameStore.listKeys`) and skips a game whose analysis, flagged
 * moves and cards are the ones recorded. So a card that appeared or went
 * missing since then sends its game through again, and so does every new
 * analysis, also one that flags the same moves: with another best move or
 * other labels the game can give other drills. Every game is gone through again when `SYNC_VERSION`
 * or the version of the mistake labels changes.
 *
 * A game on which `buildDrills` throws is counted in `failed` and left as it
 * is. It does not stop the run, and it is tried again by the next one.
 *
 * Runs on the same store never overlap. A call made while another run is
 * under way starts a new run after it, because the games may have changed in
 * between, and calls made before that new run starts share it. A shared
 * run uses the options of the latest call, so a caller that has gone away
 * (its signal aborted) does not stop the run for the caller that replaced it.
 *
 * Another tab or a restored backup can still change the same game during a
 * run. The cards are written in one transaction that never replaces a card
 * and leaves the game alone when it has another analysis by then (see
 * `GameStore.changeGameCards`). The next run goes through it again.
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

async function readProgress(store: GameStore, stamp: string): Promise<Record<string, GameRecord>> {
  try {
    const saved = JSON.parse((await store.getSetting(SYNC_SETTING)) ?? 'null') as Partial<Progress> | null
    if (!saved || saved.stamp !== stamp || typeof saved.games !== 'object' || saved.games === null) return {}
    return saved.games
  } catch {
    return {}
  }
}

/** Groups keys by the game they belong to. */
function byGame(keys: string[], gameOf: (key: string) => string): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const key of keys) {
    const gameId = gameOf(key)
    const group = groups.get(gameId)
    if (group) group.push(key)
    else groups.set(gameId, [key])
  }
  return groups
}

/** The game of a mistake id, `${gameId}:${ply}`. */
function gameOfMistake(id: string): string {
  return id.slice(0, id.lastIndexOf(':'))
}

/** The game of a card id, `${kind}:${gameId}:${ply}`. */
function gameOfCard(id: string): string {
  return id.slice(id.indexOf(':') + 1, id.lastIndexOf(':'))
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

async function run(store: GameStore, options: SyncOptions): Promise<SyncResult> {
  const { signal, now = Date.now, pause = createYielder(), build = buildDrills } = options
  const result: SyncResult = {
    completed: false,
    games: 0,
    trainable: 0,
    unknownSide: 0,
    failed: 0,
    created: 0,
    deleted: 0,
  }
  options.onStart?.()
  if (signal?.aborted) return result

  const stamp = `${SYNC_VERSION}|${(await store.getSetting(DETAILS_SETTING)) ?? ''}`
  const before = await readProgress(store, stamp)
  const keys = await store.listKeys()
  const failedAnalyses = new Set(keys.failed)
  const stored = new Set(keys.games)
  const flagged = byGame(keys.mistakes, gameOfMistake)
  const cardIds = byGame(keys.cards, gameOfCard)
  result.games = keys.games.length

  const done: Record<string, GameRecord> = {}
  const trainable = new Set<string>()
  let built = 0
  let stopped = false
  for (const gameId of keys.analysed) {
    if (signal?.aborted) {
      stopped = true
      break
    }
    if (failedAnalyses.has(gameId) || !stored.has(gameId)) continue
    const plies = (flagged.get(gameId) ?? [])
      .map((id) => Number(id.slice(id.lastIndexOf(':') + 1)))
      .sort((a, b) => a - b)
      .join(',')
    const existing = [...(cardIds.get(gameId) ?? [])].sort()
    const known = before[gameId]
    const analysedAt = keys.analysedAt.get(gameId)
    if (known && known.a === analysedAt && known.m === plies && sameIds(known.c, existing)) {
      trainable.add(gameId)
      result.trainable++
      done[gameId] = known
      continue
    }

    // Only now are the records themselves read.
    const records = await store.readGameRecords(gameId)
    const { game, analysis, mistakes, cards } = records
    if (!game) continue
    if (game.userColor === undefined) {
      result.unknownSide++
      continue
    }
    trainable.add(gameId)
    result.trainable++
    let drills: Drill[]
    try {
      drills = build(game, analysis, mistakes, practisedIds(cards))
    } catch {
      // Its cards stay as they are, and the next run tries the game again.
      result.failed++
      continue
    }
    const wanted = new Set(drills.map((drill) => drill.id))
    const have = new Set(cards.map((card) => card.id))
    const orphans = cards.filter((card) => !wanted.has(card.id))
    const time = now()
    const fresh = drills.filter((drill) => !have.has(drill.id)).map((drill) => newCard(drill, time, game.playedAt))
    if (orphans.length > 0 || fresh.length > 0) {
      const changed = await store.changeGameCards(gameId, records, orphans, fresh)
      // The game changed meanwhile. Without a record the next run does it again.
      if (!changed) continue
      result.deleted += changed.deleted
      result.created += changed.created
    }

    done[gameId] = { m: plies, c: [...wanted].sort(), a: analysedAt }
    if (++built % SAVE_EVERY === 0) await saveProgress(store, { stamp, games: { ...before, ...done } })
    await pause()
  }

  if (stopped) {
    await saveProgress(store, { stamp, games: { ...before, ...done } })
    return result
  }
  // Cards of games that give no drills at all any more.
  for (const gameId of cardIds.keys()) {
    if (trainable.has(gameId)) continue
    const records = await store.readGameRecords(gameId)
    const { game, analysis, cards } = records
    // Restored or analysed since the run began: the next run sees to it.
    if (game?.userColor !== undefined && analysis && analysis.error === undefined) continue
    result.deleted += (await store.changeGameCards(gameId, records, cards, []))?.deleted ?? 0
  }
  await saveProgress(store, { stamp, games: done })
  result.completed = true
  return result
}

async function saveProgress(store: GameStore, progress: Progress): Promise<void> {
  await store.setSetting(SYNC_SETTING, JSON.stringify(progress))
}
