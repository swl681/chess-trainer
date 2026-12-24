/**
 * Chooses the drills of one training session from the due review cards.
 * Nothing here touches storage: the caller says how a card's drill is found.
 */
import type { MistakeLabel } from '../analysis/types'
import type { StoredGame } from '../game'
import type { GameStore } from '../store'
import { buildDrills } from './drills'
import { dueReviews, isNew, nextNewCard, practisedIds } from './scheduler'
import type { Drill, DrillKind, ReviewCard } from './types'

/** The most drills in one session. */
export const SESSION_SIZE = 10

/** The most never practised drills in one session. */
export const SESSION_NEW_LIMIT = 5

/**
 * Places kept for never practised drills while few reviews are due, so that
 * the mistakes of the last games come up soon. See `newPlaces`.
 */
export const SESSION_NEW_RESERVE = 3

/** With each further pile of this many due reviews, one place less is kept for new drills. */
export const REVIEW_PILE = 30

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
  /** Places kept for never practised drills while few reviews are due. Default `SESSION_NEW_RESERVE`. */
  newReserve?: number
  /** The most drills from one game. Default `SESSION_GAME_LIMIT`. */
  gameLimit?: number
}

/**
 * How many places a session keeps for new cards: `reserve` with fewer than
 * `REVIEW_PILE` (30) reviews due, one less from 30 on, and so on, but always
 * at least one.
 *
 * A new card asks for about a dozen answers in its first three months when 80
 * percent are right. One session of ten a day cannot keep that up for three
 * new cards every day: the due reviews would pile up, and a drill answered
 * wrongly would come back only weeks later.
 */
export function newPlaces(dueReviewCount: number, reserve: number = SESSION_NEW_RESERVE): number {
  return Math.min(reserve, Math.max(1, reserve - Math.floor(dueReviewCount / REVIEW_PILE)))
}

/**
 * Which mistake comes first among the new drills of one kind from one game:
 * a missed mate, then a missed free capture, then a mistake with any other
 * label, then the rest (safe moves and mistakes without a label).
 */
function labelRank(labels: readonly MistakeLabel[]): number {
  if (labels.includes('missed-mate')) return 0
  if (labels.includes('missed-capture')) return 1
  return labels.length > 0 ? 2 : 3
}

/**
 * Chooses the session to practise now, in order: first reviews, which are
 * answered cards that are due, then new cards.
 *
 * 1. Reviews take the places that are not kept for new cards: `size` (10)
 *    less `newPlaces` (3 to 1). The most overdue come first (`dueReviews`).
 * 2. New cards take the places that are left, at most `newLimit` (5). The
 *    newest games come first and the kinds take turns (`nextNewCard`). Among
 *    the cards of one kind from one game, missed mates and then missed free
 *    captures come first.
 * 3. Places that the new cards leave empty go to further reviews.
 *
 * Three kinds of cards are passed over:
 *
 * - a card whose drill `load` cannot find;
 * - a card on the same game and ply as a card already in the session. The
 *   three kinds of drill can share a position, and the answer to one gives
 *   the others away. The first stays, the rest wait for a later session;
 * - a card of a game that already has `gameLimit` (2) drills in the session.
 *   Drills of one game often turn on the same idea.
 *
 * @param due Every due card, as `loadDueCards` gives them, and not a
 *   shortened list: new cards are due since they were created, so a list cut
 *   off by due time can leave out the reviews or the newest games.
 */
export async function planSession(
  due: readonly ReviewCard[],
  now: number,
  load: DrillLoader,
  options: PlanOptions = {},
): Promise<SessionItem[]> {
  const {
    size = SESSION_SIZE,
    newLimit = SESSION_NEW_LIMIT,
    newReserve = SESSION_NEW_RESERVE,
    gameLimit = SESSION_GAME_LIMIT,
  } = options
  const perGame = new Map<string, number>()
  const positions = new Set<string>()
  const fits = (card: ReviewCard) =>
    !positions.has(positionOf(card)) && (perGame.get(card.gameId) ?? 0) < gameLimit
  const take = (list: SessionItem[], item: SessionItem) => {
    positions.add(positionOf(item.card))
    perGame.set(item.card.gameId, (perGame.get(item.card.gameId) ?? 0) + 1)
    list.push(item)
  }

  const reviews: SessionItem[] = []
  const waiting = dueReviews(due, now)
  async function addReviews(places: number) {
    while (reviews.length < places && waiting.length > 0) {
      const card = waiting.shift()!
      if (!fits(card)) continue
      const loaded = await load(card)
      if (loaded) take(reviews, { card, ...loaded })
    }
  }

  await addReviews(size - Math.min(newPlaces(waiting.length, newReserve), newLimit))

  const fresh: SessionItem[] = []
  const places = Math.min(newLimit, size - reviews.length)
  let candidates = due.filter(isNew)
  while (fresh.length < places) {
    candidates = candidates.filter(fits)
    const next = nextNewCard(
      candidates,
      now,
      fresh.map((item) => item.card),
    )
    if (!next) break
    // The drills of one game are built together, so its other cards cost nothing more.
    const siblings = candidates
      .filter((card) => card.gameId === next.gameId && card.kind === next.kind)
      .sort((a, b) => a.ply - b.ply)
    const found: SessionItem[] = []
    for (const card of siblings) {
      const loaded = await load(card)
      if (loaded) found.push({ card, ...loaded })
    }
    found.sort((a, b) => labelRank(a.drill.labels) - labelRank(b.drill.labels))
    if (found.length > 0) take(fresh, found[0])
    const gone = new Set(siblings.filter((card) => !found.some((item) => item.card === card)))
    candidates = candidates.filter((card) => !gone.has(card))
  }

  await addReviews(size - fresh.length)
  return [...reviews, ...fresh]
}

/** The cards with the same position: see `planSession`. */
function positionOf(card: ReviewCard): string {
  return `${card.gameId}:${card.ply}`
}

/**
 * Every card that is due, each new one with the date of its game. Cards made
 * before the date was recorded, also those from an older backup, and cards of
 * a game that had no date then (0), get it from the stored game. Nothing is written, so no answer can be lost over it.
 */
export async function loadDueCards(store: GameStore, now: number): Promise<ReviewCard[]> {
  const due = await store.listDueCards(now)
  const undated = (card: ReviewCard) => isNew(card) && !card.playedAt
  if (!due.some(undated)) return due
  const dates = await store.listGameDates()
  return due.map((card) => (undated(card) ? { ...card, playedAt: dates.get(card.gameId) ?? 0 } : card))
}

/**
 * Makes a `DrillLoader` that reads from `store`. The drills of a game are
 * built the first time one of its cards is asked for and kept for the life
 * of the loader, so make a new loader for each session.
 */
export function createDrillLoader(store: GameStore): DrillLoader {
  const games = new Map<string, Promise<{ game: StoredGame; drills: Map<string, Drill> } | undefined>>()
  async function loadGame(gameId: string) {
    const { game, analysis, mistakes, cards } = await store.readGameRecords(gameId)
    if (!game || !analysis || analysis.error !== undefined) return undefined
    const drills = buildDrills(game, analysis, mistakes, practisedIds(cards))
    return { game, drills: new Map(drills.map((drill) => [drill.id, drill])) }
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
