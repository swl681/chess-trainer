/**
 * The one to three sentences at the top of the dashboard, picked from the
 * numbers by fixed rules.
 */
import { MISTAKE_LABELS } from '../analysis/mistakeDetails'
import type { MistakeLabel } from '../analysis/types'
import {
  UNKNOWN_KEY,
  clockSentence,
  formatRate,
  notEnoughGamesSentence,
  topLabelSentence,
  trendSentence,
  type ClockKey,
} from './labels'
import type { Breakdown, HeadlineItem, Trend, TrendDirection } from './types'

/** The most frequent label is named only when it has at least this many blunders and mistakes. */
export const MIN_TOP_LABEL_COUNT = 3
/** The clock finding needs at least this many blunders with a known clock. */
export const MIN_CLOCK_BLUNDERS = 5
/** The clock finding needs at least this percentage of those blunders played with more than 2 minutes left. */
export const CLOCK_SHARE_PERCENT = 70

const AMPLE_CLOCK_KEY: ClockKey = 'over-2m'

/** The numbers the headline is picked from. */
export interface HeadlineSource {
  byLabel: Breakdown
  byClock: Breakdown
  trend: Trend
}

/**
 * Picks the headline sentences. The rules, in the order of the items:
 *
 * 1. `top-label`: the most frequent known label among blunders and
 *    mistakes, when it has at least `MIN_TOP_LABEL_COUNT` of them. It is the
 *    first row of `byLabel`, so ties go to the label with more blunders.
 *    "Other" is never named.
 * 2. `clock`: when at least `MIN_CLOCK_BLUNDERS` blunders have a known
 *    clock and at least `CLOCK_SHARE_PERCENT` percent of those were played
 *    with more than 2 minutes left.
 * 3. `trend`: when there are at least two full trend groups, blunders per
 *    game in the first games against the latest games (`Trend.comparison`).
 *    Otherwise `not-enough-games` takes its place, so a trend is never
 *    claimed from too few games.
 *
 * Exactly one of `trend` and `not-enough-games` is always present, so the
 * result has one to three items. No text contains more than the numbers
 * support: the trend sentence states the two rates and draws no conclusion.
 */
export function headline(source: HeadlineSource): HeadlineItem[] {
  const items: HeadlineItem[] = []

  const top = source.byLabel.rows[0]
  if (top && isMistakeLabel(top.key) && top.count >= MIN_TOP_LABEL_COUNT) {
    const total = source.byLabel.total
    items.push({
      kind: 'top-label',
      text: topLabelSentence(top.key, top.count, total),
      label: top.key,
      count: top.count,
      total,
    })
  }

  let withTime = 0
  let known = 0
  let unknown = 0
  for (const row of source.byClock.rows) {
    if (row.key === UNKNOWN_KEY) unknown += row.blunders
    else known += row.blunders
    if (row.key === AMPLE_CLOCK_KEY) withTime += row.blunders
  }
  // Compared as whole numbers, so exactly 70 percent passes without rounding trouble.
  if (known >= MIN_CLOCK_BLUNDERS && withTime * 100 >= known * CLOCK_SHARE_PERCENT) {
    items.push({ kind: 'clock', text: clockSentence(withTime, known, unknown), withTime, known })
  }

  const { comparison, groupSize, games } = source.trend
  if (comparison) {
    const first = comparison.first.blundersPerGame
    const latest = comparison.latest.blundersPerGame
    items.push({
      kind: 'trend',
      text: trendSentence(first, latest, groupSize),
      groupSize,
      first,
      latest,
      direction: direction(first, latest),
    })
  } else {
    const needed = groupSize * 2
    items.push({ kind: 'not-enough-games', text: notEnoughGamesSentence(games, needed), games, needed })
  }
  return items
}

function isMistakeLabel(key: string): key is MistakeLabel {
  return (MISTAKE_LABELS as readonly string[]).includes(key)
}

/** Compares the rates as the sentence shows them, so "2.4 against 2.4" is never called a change. */
function direction(first: number, latest: number): TrendDirection {
  const shownFirst = Number(formatRate(first))
  const shownLatest = Number(formatRate(latest))
  return shownLatest < shownFirst ? 'down' : shownLatest > shownFirst ? 'up' : 'flat'
}
