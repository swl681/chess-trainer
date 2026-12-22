// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MistakeLabel, Severity } from '../analysis/types'
import { MISTAKE_LABELS, knownLabels } from '../analysis/mistakeDetails'
import type { StoredGame } from '../game'
import type { StoredAnalysis, StoredMistake } from '../store'
import {
  byClock,
  byLabel,
  byMoveNumber,
  byPhase,
  bySpeed,
  dashboardStats,
  headline,
  overview,
  training,
  trend,
  type Breakdown,
  type DashboardInput,
  type DashboardStats,
} from './index'
import { DAY_MS, FUTURE_LABEL, analysis, card, deepFreeze, game, mistake, sevenGames } from './testHelpers'

const NOW = 100 * DAY_MS

/** A small repeatable random number generator (mulberry32), from 0 up to 1. */
function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Many games in every state, with mistakes by both sides and every kind of gap in the records. */
function generated(gameCount: number, mistakesPerGame: number, seed = 7): DashboardInput {
  const next = random(seed)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]
  const games: StoredGame[] = []
  const analyses: StoredAnalysis[] = []
  const mistakes: StoredMistake[] = []
  const labels: MistakeLabel[] = [...MISTAKE_LABELS, FUTURE_LABEL]
  for (let n = 0; n < gameCount; n++) {
    const id = `gen${n}`
    games.push(
      game(id, {
        userColor: pick(['white', 'black', 'white', 'black', undefined]),
        result: pick(['1-0', '0-1', '1/2-1/2', '*']),
        speed: pick(['bullet', 'blitz', 'rapid', 'classical', 'odd', undefined]),
        playedAt: next() < 0.05 ? 0 : Math.floor(next() * 1000) * DAY_MS,
      }),
    )
    const state = next()
    // Mistakes are generated for every game, so some belong to games that do not count.
    if (state >= 0.1) analyses.push(analysis(id, state < 0.2 ? 'failed' : undefined))
    const plies = new Set<number>()
    while (plies.size < mistakesPerGame) plies.add(Math.floor(next() * 140))
    for (const ply of plies) {
      const labelCount = Math.floor(next() * 3)
      mistakes.push(
        mistake(id, ply, {
          severity: pick<Severity>(['blunder', 'mistake', 'inaccuracy']),
          labels: Array.from({ length: labelCount }, () => pick(labels)),
          phase: pick(['opening', 'middlegame', 'endgame', undefined]),
          clockSeconds: pick([undefined, 5, 30, 75, 120, 121, 600]),
        }),
      )
    }
  }
  const cards = Array.from({ length: 50 }, (_, n) =>
    card(`card${n}`, {
      kind: pick(['find-better-move', 'spot-threat', 'safe-or-blunder']),
      reviews: n % 4,
      lapses: n % 2,
    }),
  )
  return { games, analyses, mistakes, cards, now: NOW }
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

/** Every number anywhere in a value. */
function numbersIn(value: unknown): number[] {
  if (typeof value === 'number') return [value]
  if (typeof value !== 'object' || value === null) return []
  return Object.values(value).flatMap(numbersIn)
}

describe('dashboardStats', () => {
  it('returns what the separate functions return', () => {
    const input: DashboardInput = { ...sevenGames(), cards: [card('a', { reviews: 2 })], now: NOW, trendGroupSize: 2 }
    const stats = dashboardStats(input)
    expect(stats).toEqual({
      overview: overview(input),
      byLabel: byLabel(input),
      byPhase: byPhase(input),
      bySpeed: bySpeed(input),
      byMoveNumber: byMoveNumber(input),
      byClock: byClock(input),
      trend: trend(input, { groupSize: 2 }),
      headline: headline({ byLabel: byLabel(input), byClock: byClock(input), trend: trend(input, { groupSize: 2 }) }),
      training: training(input.cards, NOW),
    } satisfies DashboardStats)
  })

  it('picks the headline from the numbers of the seven games', () => {
    // Groups of 10 by default: 4 analysed games are no trend. Only 2
    // blunders have a known clock, so there is no clock finding.
    expect(dashboardStats({ ...sevenGames(), cards: [], now: NOW }).headline).toEqual([
      {
        kind: 'top-label',
        text: 'Your most common type of mistake: missed captures, 3 of your 6 blunders and mistakes.',
        label: 'missed-capture',
        labels: ['missed-capture'],
        count: 3,
        total: 6,
      },
      {
        kind: 'not-enough-games',
        text: 'Not enough games yet to show a trend: 4 of the 20 analysed games it needs.',
        games: 4,
        needed: 20,
      },
    ])
  })

  it('claims a trend in the headline once there are two full groups', () => {
    const stats = dashboardStats({ ...sevenGames(), cards: [], now: NOW, trendGroupSize: 2 })
    expect(stats.headline[1]).toEqual({
      kind: 'trend',
      text: 'Blunders per game: 1.5 in your first 2 games, 0.0 in your latest 2.',
      groupSize: 2,
      first: 1.5,
      latest: 0,
      firstBlunders: 3,
      latestBlunders: 0,
      direction: 'down',
    })
  })

  it('gives finite numbers and no rows that divide by zero for empty input', () => {
    const stats = dashboardStats({ games: [], analyses: [], mistakes: [], cards: [], now: NOW })
    expect(numbersIn(stats).every(Number.isFinite)).toBe(true)
    expect(sum(numbersIn({ ...stats, trend: { ...stats.trend, groupSize: 0 }, headline: [] }))).toBe(0)
    expect(stats.headline.map((item) => item.kind)).toEqual(['not-enough-games'])
  })

  it('gives finite numbers when no game is analysed', () => {
    const stats = dashboardStats({ games: [game('a'), game('b')], analyses: [], mistakes: [], cards: [], now: NOW })
    expect(stats.overview.games).toMatchObject({ stored: 2, analysed: 0, notAnalysed: 2 })
    expect(numbersIn(stats).every(Number.isFinite)).toBe(true)
  })

  it('does not change its input', () => {
    const input = deepFreeze(generated(60, 6))
    const before = JSON.stringify(input)
    expect(() => dashboardStats(input)).not.toThrow()
    expect(JSON.stringify(input)).toBe(before)
  })

  it('adds up across every breakdown of a large generated set of games', () => {
    const input = generated(400, 8)
    const stats = dashboardStats(input)

    // Counted again here in the plainest way, without the code under test.
    const failed = new Set(input.analyses.filter((a) => a.error !== undefined).map((a) => a.gameId))
    const good = new Set(input.analyses.filter((a) => a.error === undefined).map((a) => a.gameId))
    const analysed = input.games.filter((g) => good.has(g.id) && g.userColor !== undefined)
    const sideOf = new Map(analysed.map((g) => [g.id, g.userColor === 'white' ? 'w' : 'b']))
    const own = input.mistakes.filter((m) => sideOf.get(m.gameId) === m.color)
    const blunders = own.filter((m) => m.severity === 'blunder')
    const mistakes = own.filter((m) => m.severity === 'mistake')
    const counted = [...blunders, ...mistakes]
    const dated = new Set(analysed.filter((g) => g.playedAt > 0).map((g) => g.id))
    const inTrend = counted.filter((m) => dated.has(m.gameId))

    expect(analysed.length).toBeGreaterThan(200)
    expect(blunders.length).toBeGreaterThan(200)
    expect(stats.overview.games).toEqual({
      stored: input.games.length,
      analysed: analysed.length,
      sideUnknown: input.games.filter((g) => good.has(g.id) && g.userColor === undefined).length,
      failed: input.games.filter((g) => failed.has(g.id)).length,
      notAnalysed: input.games.filter((g) => !good.has(g.id) && !failed.has(g.id)).length,
    })
    const { stored, analysed: analysedCount, sideUnknown, failed: failedCount, notAnalysed } = stats.overview.games
    expect(analysedCount + sideUnknown + failedCount + notAnalysed).toBe(stored)
    expect(sum(Object.values(stats.overview.results))).toBe(stored)

    expect(stats.overview.blunders).toBe(blunders.length)
    expect(stats.overview.mistakes).toBe(mistakes.length)
    expect(stats.overview.inaccuracies).toBe(own.length - counted.length)
    expect(stats.overview.mistakesOrWorse).toBe(counted.length)
    expect(stats.overview.blundersPerGame).toBeCloseTo(blunders.length / analysed.length, 12)
    expect(stats.overview.gamesWithBlunder).toBe(new Set(blunders.map((m) => m.gameId)).size)

    // Every breakdown in which a move is in exactly one row adds up to the totals.
    const exclusive: Breakdown[] = [stats.byPhase, stats.bySpeed, stats.byMoveNumber, stats.byClock]
    for (const breakdown of exclusive) {
      expect(breakdown).toMatchObject({ total: counted.length, blunders: blunders.length, mistakes: mistakes.length })
      expect(sum(breakdown.rows.map((row) => row.count))).toBe(counted.length)
      expect(sum(breakdown.rows.map((row) => row.blunders))).toBe(blunders.length)
      expect(sum(breakdown.rows.map((row) => row.mistakes))).toBe(mistakes.length)
      expect(sum(breakdown.rows.map((row) => row.share))).toBeCloseTo(1, 9)
    }
    expect(stats.byPhase.rows.at(-1)?.key).toBe('unknown')
    expect(stats.byClock.rows.at(-1)?.key).toBe('unknown')
    expect(sum(stats.bySpeed.rows.map((row) => row.games))).toBe(analysed.length)
    expect(stats.bySpeed.games).toBe(analysed.length)

    // By label a move counts once per distinct known label, or once under "Other".
    const labelSlots = counted.map((m) => new Set(knownLabels(m.labels)).size || 1)
    expect(stats.byLabel.total).toBe(counted.length)
    expect(sum(stats.byLabel.rows.map((row) => row.count))).toBe(sum(labelSlots))
    expect(stats.byLabel.rows.at(-1)).toMatchObject({
      key: 'other',
      count: counted.filter((m) => knownLabels(m.labels).length === 0).length,
    })
    expect(stats.byLabel.rows.every((row) => row.count > 0)).toBe(true)
    const counts = stats.byLabel.rows.slice(0, -1).map((row) => row.count)
    expect(counts).toEqual([...counts].sort((a, b) => b - a))

    // The trend groups cover every dated analysed game and each of its counted moves once.
    const { groups, labels, groupSize } = stats.trend
    expect(dated.size).toBeLessThan(analysed.length)
    expect(stats.trend.games).toBe(dated.size)
    expect(stats.trend.undatedGames).toBe(analysed.length - dated.size)
    expect(sum(groups.map((group) => group.games))).toBe(dated.size)
    expect(sum(groups.map((group) => group.blunders))).toBe(inTrend.filter((m) => m.severity === 'blunder').length)
    expect(sum(groups.map((group) => group.mistakesOrWorse))).toBe(inTrend.length)
    expect(groups.slice(0, -1).every((group) => group.games === groupSize && !group.partial)).toBe(true)
    expect(groups.every((group, index) => group.firstGame === index * groupSize + 1)).toBe(true)
    const dates = groups.flatMap((group) => [group.from, group.to])
    expect(dates.every((date) => date > 0)).toBe(true)
    expect(dates).toEqual([...dates].sort((a, b) => a - b))
    const slotsInTrend = inTrend.map((m) => new Set(knownLabels(m.labels)).size || 1)
    expect(sum(labels.map((label) => label.total))).toBe(sum(slotsInTrend))
    for (const label of labels) {
      expect(label.counts.length).toBe(groups.length)
      expect(sum(label.counts)).toBe(label.total)
    }

    expect(numbersIn(stats).every(Number.isFinite)).toBe(true)
  })

  it('handles 5,000 mistakes quickly', () => {
    const input = generated(625, 8, 11)
    expect(input.mistakes.length).toBe(5000)
    dashboardStats(input)
    const started = performance.now()
    dashboardStats(input)
    // Measured at a few milliseconds. The bound is loose so that a busy machine does not fail the test.
    expect(performance.now() - started).toBeLessThan(500)
  })
})
