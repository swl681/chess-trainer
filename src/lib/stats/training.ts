/** How the training is going, from the review cards. */
import { summarise } from '../training/scheduler'
import type { DrillKind, ReviewCard } from '../training/types'
import { DRILL_KIND_NAMES } from './labels'
import type { DrillKindRow, TrainingStats } from './types'

const KINDS: readonly DrillKind[] = ['find-better-move', 'spot-threat', 'safe-or-blunder']
const WEEK_MS = 7 * 86_400_000

/** A stored count, or 0 when it is not a finite, positive number. */
function count(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** 1 minus lapses over answers, kept between 0 and 1. Absent when there are no answers. */
function successRate(answers: number, lapses: number): number | undefined {
  if (!(answers > 0)) return undefined
  return Math.min(1, Math.max(0, 1 - lapses / answers))
}

/**
 * The state of the review cards at `now`: the counts of `summarise`, one row
 * per drill kind (always all kinds, in a fixed order), and how many cards
 * were answered in the last 7 days.
 *
 * The success rate is 1 minus lapses over answers. A card answered wrongly
 * comes back until it is answered correctly, so this is close to the share
 * of answers that were right at the first try. A card counts as reviewed in
 * the last 7 days when its last answer is at most 7 days before `now`.
 * Answer and lapse counts that are not finite numbers count as 0. A
 * card of a kind this version does not know counts in the totals and gets
 * no row.
 */
export function training(cards: readonly ReviewCard[], now: number): TrainingStats {
  const rows = new Map<string, DrillKindRow>(
    KINDS.map((kind) => [
      kind,
      { key: kind, label: DRILL_KIND_NAMES[kind], cards: 0, answered: 0, answers: 0, lapses: 0 },
    ]),
  )
  let answers = 0
  let lapses = 0
  let reviewedLast7Days = 0
  for (const card of cards) {
    const cardAnswers = count(card.reviews)
    const cardLapses = count(card.lapses)
    answers += cardAnswers
    lapses += cardLapses
    if (card.lastReviewedAt !== undefined && card.lastReviewedAt >= now - WEEK_MS) reviewedLast7Days++
    const row = rows.get(card.kind)
    if (!row) continue
    row.cards++
    if (cardAnswers > 0) row.answered++
    row.answers += cardAnswers
    row.lapses += cardLapses
  }

  const kinds = [...rows.values()]
  for (const row of kinds) {
    const rate = successRate(row.answers, row.lapses)
    if (rate !== undefined) row.successRate = rate
  }
  const result: TrainingStats = { summary: summarise([...cards], now), kinds, answers, lapses, reviewedLast7Days }
  const rate = successRate(answers, lapses)
  if (rate !== undefined) result.successRate = rate
  return result
}
