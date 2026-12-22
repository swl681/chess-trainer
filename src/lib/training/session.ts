/**
 * Chooses the drills of one training session from the due review cards.
 * Nothing here touches storage: the caller says how a card's drill is found.
 */
import type { StoredGame } from '../game'
import type { GameStore } from '../store'
import { buildDrills } from './drills'
import { isNew, pickSession } from './scheduler'
import type { Drill, DrillKind, ReviewCard } from './types'

/** The most drills in one session. */
export const SESSION_SIZE = 10

/** The most never practised drills in one session. */
export const SESSION_NEW_LIMIT = 5

/** The most drills from one game in one session. */
export const SESSION_GAME_LIMIT = 2

/** A drill with the game it came from. */
export interface LoadedDrill {
  drill: Drill
  game: StoredGame
}

/** One drill of a session, with the card that records how it went. */
export interface SessionItem extends LoadedDrill {
  card: ReviewCard
}

/** Finds the drill of a card, or nothing when it can no longer be built. */
export type DrillLoader = (card: ReviewCard) => Promise<LoadedDrill | undefined>

export interface PlanOptions {
  /** The most drills in the session. Default `SESSION_SIZE`. */
  size?: number
  /** The most never practised drills. Default `SESSION_NEW_LIMIT`. */
  newLimit?: number
  /** The most drills from one game. Default `SESSION_GAME_LIMIT`. */
  gameLimit?: number
}

/**
 * Chooses the session to practise now, in order.
 *
 * The cards come from `pickSession`: answered cards that are due, the most
 * overdue first, then new cards with the kinds taking turns, at most `size`
 * (10) in all and `newLimit` (5) new ones. Two things are then left out:
 *
 * - a card whose drill `load` cannot find;
 * - a card on the same game and ply as a card already in the session. The
 *   three kinds of drill can share a position, and the answer to one gives
 *   the others away. The first stays, the rest wait for a later session;
 * - a card of a game that already has `gameLimit` (2) drills in the session.
 *   Drills of one game often turn on the same idea.
 *
 * Places freed this way are filled from the remaining due cards by the same
 * rule, until the session is full or no due card is left.
 *
 * @param due Every due card, for example all of `GameStore.listDueCards`.
 */
export async function planSession(
  due: readonly ReviewCard[],
  now: number,
  load: DrillLoader,
  options: PlanOptions = {},
): Promise<SessionItem[]> {
  const { size = SESSION_SIZE, newLimit = SESSION_NEW_LIMIT, gameLimit = SESSION_GAME_LIMIT } = options
  const perGame = new Map<string, number>()
  const session: SessionItem[] = []
  const positions = new Set<string>()
  let remaining = [...due]
  let newCards = 0
  while (session.length < size) {
    const picked = pickSession(remaining, now, { size: size - session.length, newLimit: newLimit - newCards })
    if (picked.length === 0) break
    for (const card of picked) {
      const position = `${card.gameId}:${card.ply}`
      if (positions.has(position)) continue
      const fromGame = perGame.get(card.gameId) ?? 0
      if (fromGame >= gameLimit) continue
      const loaded = await load(card)
      if (!loaded) continue
      positions.add(position)
      perGame.set(card.gameId, fromGame + 1)
      session.push({ card, ...loaded })
      if (isNew(card)) newCards++
    }
    const tried = new Set(picked.map((card) => card.id))
    remaining = remaining.filter((card) => !tried.has(card.id))
  }
  return session
}

/**
 * Makes a `DrillLoader` that reads from `store`. The drills of a game are
 * built the first time one of its cards is asked for and kept for the life
 * of the loader, so make a new loader for each session.
 */
export function createDrillLoader(store: GameStore): DrillLoader {
  const games = new Map<string, Promise<{ game: StoredGame; drills: Map<string, Drill> } | undefined>>()
  async function loadGame(gameId: string) {
    const [game, analysis, mistakes] = await Promise.all([
      store.getGame(gameId),
      store.getAnalysis(gameId),
      store.listGameMistakes(gameId),
    ])
    if (!game || !analysis || analysis.error !== undefined) return undefined
    return { game, drills: new Map(buildDrills(game, analysis, mistakes).map((drill) => [drill.id, drill])) }
  }
  return async (card) => {
    let loading = games.get(card.gameId)
    if (!loading) {
      loading = loadGame(card.gameId)
      games.set(card.gameId, loading)
    }
    const found = await loading
    const drill = found?.drills.get(card.id)
    return found && drill ? { drill, game: found.game } : undefined
  }
}

/** How one drill of a session went: the first answer, which is the one that counts. */
export interface SessionAnswer {
  kind: DrillKind
  correct: boolean
}

/** A finished session in numbers. */
export interface SessionTally {
  total: number
  correct: number
  /** The kinds with at least one wrong answer, with how many, in a fixed order. */
  missed: { kind: DrillKind; count: number }[]
  /** Wrong answers: these drills come back after the retry delay. */
  again: number
}

const KINDS: readonly DrillKind[] = ['find-better-move', 'spot-threat', 'safe-or-blunder']

/** Adds up the answers of a session. */
export function tallySession(answers: readonly SessionAnswer[]): SessionTally {
  const wrong = answers.filter((answer) => !answer.correct)
  return {
    total: answers.length,
    correct: answers.length - wrong.length,
    missed: KINDS.map((kind) => ({ kind, count: wrong.filter((answer) => answer.kind === kind).length })).filter(
      (entry) => entry.count > 0,
    ),
    again: wrong.length,
  }
}

/** How long until a moment, in words: "in 8 minutes", "in 3 hours", "in 2 days". */
export function untilText(ms: number): string {
  const plural = (n: number, unit: string) => `in ${n.toLocaleString()} ${unit}${n === 1 ? '' : 's'}`
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return plural(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours < 24) return plural(hours, 'hour')
  return plural(Math.round(hours / 24), 'day')
}
