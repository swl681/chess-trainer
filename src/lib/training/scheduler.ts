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

/**
 * The order in which kinds take turns in a session, see `pickSession`. A kind
 * that is not listed here comes after these.
 */
const KIND_ORDER: readonly DrillKind[] = ['find-better-move', 'spot-threat', 'safe-or-blunder']

/** The card of a drill that was never practised: due at once. */
export function newCard(drill: Pick<Drill, 'id' | 'kind' | 'gameId' | 'ply'>, now: number): ReviewCard {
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

export interface SessionOptions {
  /** The most cards in the session. */
  size: number
  /** The most never answered cards in the session. Defaults to `size`. */
  newLimit?: number
}

/**
 * Chooses the cards to practise now, in the order to practise them. Only due
 * cards are chosen, and the same input always gives the same session.
 *
 * 1. Cards that were answered before and are due, the most overdue first.
 *    Cards due at the same moment are ordered by id.
 * 2. Then cards that were never answered, as far as `size` and `newLimit`
 *    allow. The oldest come first, and cards created at the same moment are
 *    ordered by game, then by ply. So that one session does not consist of a
 *    single kind of drill, the kinds take turns: the first card of each kind
 *    in the order find-better-move, spot-threat, safe-or-blunder, then the
 *    second card of each kind, and so on. A kind that has run out is skipped.
 *
 * Give it every due card, for example all of `GameStore.listDueCards`, and
 * not a shortened list. Never answered cards are due since they were
 * created, so a list cut off by due time can consist of them alone and leave
 * out the overdue cards that belong first.
 *
 * The given array is not changed.
 */
export function pickSession(cards: ReviewCard[], now: number, options: SessionOptions): ReviewCard[] {
  const size = Math.max(0, Math.floor(options.size))
  const due = cards.filter((card) => isDue(card, now))
  const overdue = due.filter((card) => !isNew(card)).sort((a, b) => a.dueAt - b.dueAt || compareText(a.id, b.id))
  const session = overdue.slice(0, size)

  const newLimit = Math.max(0, Math.floor(options.newLimit ?? size))
  const room = Math.min(newLimit, size - session.length)
  if (room > 0) session.push(...interleaveKinds(due.filter(isNew)).slice(0, room))
  return session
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

/** Orders cards oldest first and lets the kinds take turns, see `pickSession`. */
function interleaveKinds(cards: ReviewCard[]): ReviewCard[] {
  const byKind = new Map<DrillKind, ReviewCard[]>(KIND_ORDER.map((kind) => [kind, []]))
  const sorted = [...cards].sort(
    (a, b) => a.createdAt - b.createdAt || compareText(a.gameId, b.gameId) || a.ply - b.ply || compareText(a.id, b.id),
  )
  for (const card of sorted) {
    const queue = byKind.get(card.kind)
    if (queue) queue.push(card)
    else byKind.set(card.kind, [card])
  }
  const queues = [...byKind.values()]
  const result: ReviewCard[] = []
  for (let turn = 0; result.length < sorted.length; turn++) {
    for (const queue of queues) {
      if (turn < queue.length) result.push(queue[turn])
    }
  }
  return result
}

/** Compares by code units, so the order does not depend on the browser's language. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
