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
  trendCountsSentence,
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

/** A change in blunders per game under this is flat, when it is also small relative to the rate. */
export const FLAT_ABSOLUTE = 0.05
/** A change under this share of the larger rate is flat, when it is also small in absolute terms. */
export const FLAT_RELATIVE = 0.05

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
 *    first row of `byLabel`. When the second row has the same count, both
 *    are named, and never more than two. "Other" is never named, and the
 *    sentence says "type of mistake" because unlabelled moves can outnumber it.
 * 2. `clock`: when at least `MIN_CLOCK_BLUNDERS` blunders have a known
 *    clock and at least `CLOCK_SHARE_PERCENT` percent of those were played
 *    with more than 2 minutes left. Mistakes do not count here.
 * 3. `trend`: when there are at least two full trend groups, blunders per
 *    game in the first games against the latest games (`Trend.comparison`).
 *    The direction comes from the unrounded rates (see `direction`). When
 *    the rates differ but read the same with one decimal, the sentence gives
 *    the blunder counts instead. Otherwise `not-enough-games` takes its
 *    place, so a trend is never claimed from too few games.
 *
 * Exactly one of `trend` and `not-enough-games` is always present, so the
 * result has one to three items. No text contains more than the numbers
 * support: the trend sentence states the two rates and draws no conclusion.
 */
export function headline(source: HeadlineSource): HeadlineItem[] {
  const items: HeadlineItem[] = []

  const rows = source.byLabel.rows
  const top = rows[0]
  if (top && isMistakeLabel(top.key) && top.count >= MIN_TOP_LABEL_COUNT) {
    const labels: MistakeLabel[] = [top.key]
    const second = rows[1]
    if (second && isMistakeLabel(second.key) && second.count === top.count) labels.push(second.key)
    const total = source.byLabel.total
    items.push({
      kind: 'top-label',
      text: topLabelSentence(labels, top.count, total),
      label: top.key,
      labels,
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
    const way = direction(first, latest)
    // Rates that differ but read the same with one decimal would look like no change: give the counts.
    const sameAsShown = formatRate(first) === formatRate(latest)
    items.push({
      kind: 'trend',
      text:
        sameAsShown && way !== 'flat'
          ? trendCountsSentence(comparison.first.blunders, comparison.latest.blunders, groupSize)
          : trendSentence(first, latest, groupSize),
      groupSize,
      first,
      latest,
      firstBlunders: comparison.first.blunders,
      latestBlunders: comparison.latest.blunders,
      direction: way,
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

/**
 * Compares the unrounded rates. A change counts as flat only when it is
 * small both ways: under `FLAT_ABSOLUTE` blunders per game and under
 * `FLAT_RELATIVE` of the larger rate.
 */
function direction(first: number, latest: number): TrendDirection {
  const change = Math.abs(latest - first)
  if (change === 0) return 'flat'
  if (change < FLAT_ABSOLUTE && change < FLAT_RELATIVE * Math.max(first, latest)) return 'flat'
  return latest < first ? 'down' : 'up'
}
