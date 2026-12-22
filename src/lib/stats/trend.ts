/**
 * Blunders and mistakes per game over time. A player with few games gets
 * nothing from calendar buckets, so the games are grouped by count instead:
 * consecutive groups of analysed games in date order.
 */
import { LABEL_ROWS, compareLabelRows, labelTallyIndexes } from './gameStats'
import { gameRangeLabel } from './labels'
import { prepare, ratio, type Prepared } from './prepare'
import type { GameGroupNumbers, LabelTrend, StatsSource, Trend, TrendGroup } from './types'

/** Analysed games per trend group, unless the caller asks for another size. */
export const DEFAULT_TREND_GROUP_SIZE = 10

export interface TrendOptions {
  /** Analysed games per group. A value that is not a whole number of at least 1 gives the default. */
  groupSize?: number
}

function numbers(games: number, blunders: number, mistakesOrWorse: number): GameGroupNumbers {
  return {
    games,
    blunders,
    mistakes: mistakesOrWorse - blunders,
    mistakesOrWorse,
    blundersPerGame: ratio(blunders, games),
    mistakesOrWorsePerGame: ratio(mistakesOrWorse, games),
  }
}

/**
 * The analysed games in date order, cut into consecutive groups of
 * `groupSize` games, oldest first, each with its blunders and mistakes per
 * game and its date range. The last group holds what is left and is marked
 * `partial` when it is smaller. Games with an unknown date cannot be placed
 * in time: they and their moves are left out of the groups, the labels and
 * the comparison, and `undatedGames` says how many there are.
 *
 * `labels` gives the same per kind of mistake, for each label that occurs
 * (see `byLabel` for how moves are counted and ordered).
 *
 * `comparison` sets the first `groupSize` games against the latest
 * `groupSize` games. It is present only with at least two full groups, so
 * the two sets never overlap. Nothing else here should be read as a trend.
 */
export function trend(source: StatsSource, options: TrendOptions = {}): Trend {
  return trendOf(prepare(source), options)
}

/** See `trend`. */
export function trendOf(prepared: Prepared, options: TrendOptions = {}): Trend {
  const asked = options.groupSize
  const groupSize = asked !== undefined && Number.isInteger(asked) && asked >= 1 ? asked : DEFAULT_TREND_GROUP_SIZE
  // The dated games are the first entries of `prepared.games`.
  const games = prepared.datedGames
  const groupCount = Math.ceil(games / groupSize)
  const fullGroups = Math.floor(games / groupSize)

  const blunders = new Array<number>(groupCount).fill(0)
  const counts = new Array<number>(groupCount).fill(0)
  const labelTallies = LABEL_ROWS.map((row, order) => ({
    ...row,
    order,
    count: 0,
    blunders: 0,
    counts: new Array<number>(groupCount).fill(0),
  }))
  // The first and the latest `groupSize` games, for the comparison.
  const latestStart = games - groupSize
  const first = { blunders: 0, count: 0 }
  const latest = { blunders: 0, count: 0 }

  for (const move of prepared.moves) {
    if (move.gameIndex >= games) continue
    const group = Math.floor(move.gameIndex / groupSize)
    counts[group]++
    if (move.blunder) blunders[group]++
    for (const index of labelTallyIndexes(move.mistake.labels)) {
      const tally = labelTallies[index]
      tally.count++
      if (move.blunder) tally.blunders++
      tally.counts[group]++
    }
    if (move.gameIndex < groupSize) {
      first.count++
      if (move.blunder) first.blunders++
    }
    if (move.gameIndex >= latestStart) {
      latest.count++
      if (move.blunder) latest.blunders++
    }
  }

  const groups: TrendGroup[] = []
  for (let index = 0; index < groupCount; index++) {
    const start = index * groupSize
    const end = Math.min(games, start + groupSize)
    const group: TrendGroup = {
      key: `games-${start + 1}-${end}`,
      label: gameRangeLabel(start + 1, end),
      firstGame: start + 1,
      lastGame: end,
      partial: end - start < groupSize,
      ...numbers(end - start, blunders[index], counts[index]),
      // The games are in date order, so the first and the last give the range.
      from: prepared.games[start].playedAt,
      to: prepared.games[end - 1].playedAt,
    }
    groups.push(group)
  }

  const labels: LabelTrend[] = labelTallies
    .filter((tally) => tally.count > 0)
    .sort(compareLabelRows)
    .map((tally) => ({
      key: tally.key,
      label: tally.label,
      total: tally.count,
      counts: tally.counts,
      perGame: tally.counts.map((count, index) => ratio(count, groups[index].games)),
    }))

  const undatedGames = prepared.games.length - games
  const result: Trend = { groupSize, games, undatedGames, fullGroups, groups, labels }
  if (fullGroups >= 2) {
    result.comparison = {
      first: numbers(groupSize, first.blunders, first.count),
      latest: numbers(groupSize, latest.blunders, latest.count),
    }
  }
  return result
}
