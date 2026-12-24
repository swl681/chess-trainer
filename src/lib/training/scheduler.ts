/**
 * Spaced repetition for the trainer: when each drill comes back. Pure logic,
 * without storage and without a clock: every function takes the current time
 * in milliseconds since the epoch.
 *
 * The rule, in full:
 *
 * - A new card is due at once, with interval 0 and ease `START_EASE`.
 * - A wrong answer sets the streak to 0, counts a lapse, lowers the ease by
 *   `EASE_PENALTY` (never below `MIN_EASE`), sets the interval to 0 and makes
 *   the card due again `RETRY_MINUTES` minutes later, so that it returns in
 *   the same session.
 * - A correct answer raises the streak by 1 and leaves the ease as it is. The
 *   new interval depends on the new streak: `FIRST_INTERVAL_DAYS` for the
 *   first correct answer in a row, `SECOND_INTERVAL_DAYS` for the second, and
 *   from the third on the old interval times the ease, rounded to whole days
 *   and at most `MAX_INTERVAL_DAYS`. The card is due that many days after the
 *   answer.
 * - The time of the answer does not change the interval. A correct answer
 *   given long after the due date earns the same interval as one given on
 *   time, counted from the moment of the answer, so being late is never
 *   punished. An answer given before the due date is treated the same way.
 * - After a lapse the card starts again at 1 day and 3 days, and then grows
 *   more slowly than before because of the lower ease.
 */
import type { Drill, DrillKind, ReviewCard } from './types'

/** The ease of a new card. */
export const START_EASE = 2.5
/** The ease never drops below this. */
export const MIN_EASE = 1.3
/** How much a wrong answer lowers the ease. */
export const EASE_PENALTY = 0.2
/** A card answered wrongly is due again after this many minutes. */
export const RETRY_MINUTES = 10
/** The interval after the first correct answer in a row. */
export const FIRST_INTERVAL_DAYS = 1
/** The interval after the second correct answer in a row. */
export const SECOND_INTERVAL_DAYS = 3
/** No interval is longer than this. */
export const MAX_INTERVAL_DAYS = 180
/** A reviewed card with an interval of at least this many days counts as mature. */
export const MATURE_INTERVAL_DAYS = 21

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

const WEEK_MS = 7 * DAY_MS

/** The order in which kinds take turns in a session, see `nextNewCard`. */
const KIND_ORDER: readonly DrillKind[] = ['find-better-move', 'spot-threat', 'safe-or-blunder']

/**
 * The card of a drill that was never practised: due at once.
 *
 * @param playedAt Start time of the game, 0 when unknown. New cards are
 *   practised newest game first.
 */
export function newCard(
  drill: Pick<Drill, 'id' | 'kind' | 'gameId' | 'ply'>,
  now: number,
  playedAt?: number,
): ReviewCard {
  return {
    id: drill.id,
    kind: drill.kind,
    gameId: drill.gameId,
    ply: drill.ply,
    dueAt: now,
    intervalDays: 0,
    ease: START_EASE,
    streak: 0,
    lapses: 0,
    reviews: 0,
    createdAt: now,
    ...(playedAt === undefined ? {} : { playedAt }),
  }
}

/**
 * The card after one answer, by the rule at the top of this file. Returns a
 * new card and leaves the given one unchanged.
 */
export function review(card: ReviewCard, correct: boolean, now: number): ReviewCard {
  const answered = { ...card, reviews: card.reviews + 1, lastReviewedAt: now }
  if (!correct) {
    return {
      ...answered,
      streak: 0,
      lapses: card.lapses + 1,
      // Rounded so that repeated lapses do not collect floating point noise.
      ease: Math.max(MIN_EASE, Math.round((card.ease - EASE_PENALTY) * 100) / 100),
      intervalDays: 0,
      dueAt: now + RETRY_MINUTES * MINUTE_MS,
    }
  }
  const streak = card.streak + 1
  const intervalDays =
    streak === 1
      ? FIRST_INTERVAL_DAYS
      : streak === 2
        ? SECOND_INTERVAL_DAYS
        : Math.min(MAX_INTERVAL_DAYS, Math.round(card.intervalDays * card.ease))
  return { ...answered, streak, intervalDays, dueAt: now + intervalDays * DAY_MS }
}

/** True when the card should be practised now. A card due exactly now is due. */
export function isDue(card: ReviewCard, now: number): boolean {
  return card.dueAt <= now
}

/** True when the card was never answered. */
export function isNew(card: ReviewCard): boolean {
  return card.reviews === 0
}

/**
 * The ids of the cards that were answered at least once: the drills that
 * `buildDrills` has to keep. The card sync and the drill loader both ask
 * here, so that a card that is kept always has a drill when it comes up.
 */
export function practisedIds(cards: readonly ReviewCard[]): Set<string> {
  return new Set(cards.filter((card) => !isNew(card)).map((card) => card.id))
}

/**
 * The cards that were answered before and are due, the most overdue first.
 * Cards due at the same moment are ordered by id.
 */
export function dueReviews(cards: readonly ReviewCard[], now: number): ReviewCard[] {
  return cards
    .filter((card) => !isNew(card) && isDue(card, now))
    .sort((a, b) => a.dueAt - b.dueAt || compareText(a.id, b.id))
}

/**
 * The never answered card to practise next, or nothing when there is none.
 * The same input always gives the same card, in whatever order it arrives.
 *
 * 1. Cards of the newest week of games come first, counted back from `now`
 *    in steps of seven days. Cards of games without a date come last.
 * 2. Within a week the kinds take turns: the kind with the fewest cards in
 *    `taken` comes first, and on a tie the order is find-better-move,
 *    spot-threat, safe-or-blunder.
 * 3. Within a kind the newest game comes first, then the order is by game id,
 *    ply and card id.
 *
 * The week comes before the kind so that a kind that has run out in the
 * recent games does not bring in old games while recent cards still wait.
 *
 * @param taken The new cards that are already in the session.
 */
export function nextNewCard(
  cards: readonly ReviewCard[],
  now: number,
  taken: readonly Pick<ReviewCard, 'kind'>[] = [],
): ReviewCard | undefined {
  const used = (kind: DrillKind) => taken.filter((card) => card.kind === kind).length
  const turns = new Map(KIND_ORDER.map((kind, index) => [kind, used(kind) * KIND_ORDER.length + index]))
  const turn = (card: ReviewCard) => turns.get(card.kind) ?? Infinity
  let best: ReviewCard | undefined
  for (const card of cards) {
    if (!isNew(card) || !isDue(card, now)) continue
    if (!best || compareNew(card, best) < 0) best = card
  }
  return best

  function compareNew(a: ReviewCard, b: ReviewCard): number {
    return (
      compareNumber(weeksAgo(a, now), weeksAgo(b, now)) ||
      compareNumber(turn(a), turn(b)) ||
      compareNumber(b.playedAt || 0, a.playedAt || 0) ||
      compareText(a.gameId, b.gameId) ||
      a.ply - b.ply ||
      compareText(a.id, b.id)
    )
  }
}

/** Whole weeks since the game of the card. A game without a date is infinitely old. */
function weeksAgo(card: ReviewCard, now: number): number {
  return card.playedAt ? Math.max(0, Math.floor((now - card.playedAt) / WEEK_MS)) : Infinity
}

/** How many cards are in each state, for display. */
export interface CardSummary {
  total: number
  /** Cards that were answered before and are due now. New cards are not counted here. */
  due: number
  /** Cards that were never answered. */
  new: number
  /** Answered cards with an interval under `MATURE_INTERVAL_DAYS` days. */
  learning: number
  /** Answered cards with an interval of `MATURE_INTERVAL_DAYS` days or more. */
  mature: number
}

/**
 * Counts the cards by state. Every card is exactly one of new, learning and
 * mature, so these three add up to `total`. `due` counts the learning and
 * mature cards that are due now.
 */
export function summarise(cards: ReviewCard[], now: number): CardSummary {
  const summary: CardSummary = { total: cards.length, due: 0, new: 0, learning: 0, mature: 0 }
  for (const card of cards) {
    if (isNew(card)) {
      summary.new++
      continue
    }
    if (card.intervalDays >= MATURE_INTERVAL_DAYS) summary.mature++
    else summary.learning++
    if (isDue(card, now)) summary.due++
  }
  return summary
}

/** Like subtraction, but also right for two infinite numbers. */
function compareNumber(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Compares by code units, so the order does not depend on the browser's language. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
