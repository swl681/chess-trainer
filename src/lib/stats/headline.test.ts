// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { headline, type HeadlineSource } from './headline'
import type { Breakdown, BreakdownRow, GameGroupNumbers, Trend } from './types'

function row(key: string, count: number, blunders = count): BreakdownRow {
  return { key, label: key, count, blunders, mistakes: count - blunders, share: 0 }
}

function breakdown(total: number, ...rows: BreakdownRow[]): Breakdown {
  return { rows, total, blunders: 0, mistakes: 0 }
}

/** A breakdown by clock with this many blunders in each bucket. */
function clocks(under: number, middle: number, over: number, unknown = 0): Breakdown {
  const rows = [row('under-30s', under), row('30s-to-2m', middle), row('over-2m', over)]
  if (unknown > 0) rows.push(row('unknown', unknown))
  return breakdown(under + middle + over + unknown, ...rows)
}

/** A group of `games` games with this rate of blunders per game. */
function rates(blundersPerGame: number, games = 10): GameGroupNumbers {
  const blunders = Math.round(blundersPerGame * games)
  return { games, blunders, mistakes: 0, mistakesOrWorse: blunders, blundersPerGame, mistakesOrWorsePerGame: 0 }
}

/** A trend of `games` games in groups of 10, with a comparison when the rates are given. */
function trendOf(games: number, first?: number, latest?: number): Trend {
  const trend: Trend = {
    groupSize: 10,
    games,
    undatedGames: 0,
    fullGroups: Math.floor(games / 10),
    groups: [],
    labels: [],
  }
  if (first !== undefined && latest !== undefined) trend.comparison = { first: rates(first), latest: rates(latest) }
  return trend
}

const NOTHING: HeadlineSource = { byLabel: breakdown(0), byClock: clocks(0, 0, 0), trend: trendOf(0) }

function kinds(source: Partial<HeadlineSource>): string[] {
  return headline({ ...NOTHING, ...source }).map((item) => item.kind)
}

describe('headline', () => {
  it('says only that there are not enough games when there is nothing else to say', () => {
    expect(headline(NOTHING)).toEqual([
      {
        kind: 'not-enough-games',
        text: 'Not enough games yet to show a trend: 0 of the 20 analysed games it needs.',
        games: 0,
        needed: 20,
      },
    ])
  })

  it('gives all three sentences for numbers like the real ones', () => {
    const items = headline({
      byLabel: breakdown(65, row('missed-capture', 12, 7), row('missed-mate', 11), row('other', 30)),
      byClock: clocks(1, 1, 35),
      trend: trendOf(20, 2.4, 1.6),
    })
    expect(items).toEqual([
      {
        kind: 'top-label',
        text: 'Your most common type of mistake: missed captures, 12 of your 65 blunders and mistakes.',
        label: 'missed-capture',
        labels: ['missed-capture'],
        count: 12,
        total: 65,
      },
      {
        kind: 'clock',
        text: '35 of your 37 blunders came with more than 2 minutes on the clock. You have time to check.',
        withTime: 35,
        known: 37,
      },
      {
        kind: 'trend',
        text: 'Blunders per game: 2.4 in your first 10 games, 1.6 in your latest 10.',
        groupSize: 10,
        first: 2.4,
        latest: 1.6,
        firstBlunders: 24,
        latestBlunders: 16,
        direction: 'down',
      },
    ])
  })

  describe('the most common mistake', () => {
    it('is named from 3 moves on', () => {
      expect(kinds({ byLabel: breakdown(9, row('hung-piece', 2)) })).not.toContain('top-label')
      expect(kinds({ byLabel: breakdown(9, row('hung-piece', 3)) })).toContain('top-label')
    })

    it('is the first row', () => {
      const [item] = headline({ ...NOTHING, byLabel: breakdown(9, row('missed-mate', 4), row('hung-piece', 3)) })
      expect(item).toMatchObject({ kind: 'top-label', label: 'missed-mate', count: 4, total: 9 })
      expect(item.text).toBe('Your most common type of mistake: missed mates, 4 of your 9 blunders and mistakes.')
    })

    it('does not call a label the most common mistake when unlabelled moves outnumber it', () => {
      const [item] = headline({ ...NOTHING, byLabel: breakdown(12, row('hung-piece', 3), row('other', 9)) })
      expect(item).toMatchObject({ kind: 'top-label', label: 'hung-piece', labels: ['hung-piece'] })
      expect(item.text).toBe('Your most common type of mistake: hung pieces, 3 of your 12 blunders and mistakes.')
    })

    it('names both labels when two tie for first', () => {
      const byLabel = breakdown(20, row('missed-mate', 6), row('missed-capture', 6), row('hung-piece', 5))
      expect(headline({ ...NOTHING, byLabel })[0]).toEqual({
        kind: 'top-label',
        text:
          'Your most common types of mistake: missed mates and missed captures, ' +
          '6 each of your 20 blunders and mistakes.',
        label: 'missed-mate',
        labels: ['missed-mate', 'missed-capture'],
        count: 6,
        total: 20,
      })
    })

    it('names only the first two when three tie for first', () => {
      const byLabel = breakdown(9, row('missed-mate', 3), row('missed-fork', 3), row('missed-pin', 3))
      const [item] = headline({ ...NOTHING, byLabel })
      expect(item).toMatchObject({ labels: ['missed-mate', 'missed-fork'], count: 3 })
      expect(item.text).toBe(
        'Your most common types of mistake: missed mates and missed forks, 3 each of your 9 blunders and mistakes.',
      )
    })

    it('does not name "Other" when it ties with the first label', () => {
      const [item] = headline({ ...NOTHING, byLabel: breakdown(8, row('missed-mate', 4), row('other', 4)) })
      expect(item).toMatchObject({ labels: ['missed-mate'] })
      expect(item.text).toBe('Your most common type of mistake: missed mates, 4 of your 8 blunders and mistakes.')
    })

    it('is never "Other"', () => {
      expect(kinds({ byLabel: breakdown(40, row('other', 40)) })).not.toContain('top-label')
    })
  })

  describe('the clock finding', () => {
    it('needs 70 percent of the blunders with a known clock', () => {
      expect(kinds({ byClock: clocks(2, 1, 7) })).toContain('clock')
      expect(kinds({ byClock: clocks(2, 2, 6) })).not.toContain('clock')
      expect(kinds({ byClock: clocks(20, 11, 69) })).not.toContain('clock')
      expect(kinds({ byClock: clocks(20, 10, 70) })).toContain('clock')
    })

    it('needs 5 blunders with a known clock', () => {
      expect(kinds({ byClock: clocks(0, 0, 4) })).not.toContain('clock')
      expect(kinds({ byClock: clocks(0, 0, 4, 20) })).not.toContain('clock')
      expect(kinds({ byClock: clocks(0, 0, 5) })).toContain('clock')
    })

    it('counts blunders and not mistakes', () => {
      const byClock = breakdown(30, row('under-30s', 5, 5), row('30s-to-2m', 0), row('over-2m', 25, 5))
      expect(kinds({ byClock })).not.toContain('clock')
    })

    it('gives no finding for 4 blunders and 3 mistakes with more than 2 minutes left', () => {
      // Counting the mistakes too would make 7 moves, enough for the finding.
      const byClock = breakdown(7, row('under-30s', 0), row('30s-to-2m', 0), row('over-2m', 7, 4))
      expect(kinds({ byClock })).not.toContain('clock')
      // A fifth blunder is enough.
      const withFive = breakdown(8, row('under-30s', 0), row('30s-to-2m', 0), row('over-2m', 8, 5))
      expect(headline({ ...NOTHING, byClock: withFive })[0]).toMatchObject({ kind: 'clock', withTime: 5, known: 5 })
    })

    it('says so when some blunders have no clock, and leaves them out of the share', () => {
      const items = headline({ ...NOTHING, byClock: clocks(1, 2, 7, 90) })
      expect(items[0]).toEqual({
        kind: 'clock',
        text:
          '7 of your 10 blunders with a recorded clock came with more than 2 minutes on the clock. ' +
          'You have time to check.',
        withTime: 7,
        known: 10,
      })
    })
  })

  describe('the trend', () => {
    it('is never claimed without a comparison, however many games there are', () => {
      expect(headline({ ...NOTHING, trend: trendOf(19) })).toEqual([
        {
          kind: 'not-enough-games',
          text: 'Not enough games yet to show a trend: 19 of the 20 analysed games it needs.',
          games: 19,
          needed: 20,
        },
      ])
    })

    it('replaces the not enough games item once there is a comparison', () => {
      expect(kinds({ trend: trendOf(20, 1, 1) })).toEqual(['trend'])
    })

    it.each([
      [2.4, 1.6, 'down'],
      [1.6, 2.4, 'up'],
      [2, 2, 'flat'],
      [0, 0, 'flat'],
      // Under 0.05 and under 5 percent of the larger rate: no change.
      [2, 2.04, 'flat'],
      [2.04, 2, 'flat'],
      // More than 0.05 is a change, however small next to the rate.
      [2, 2.06, 'up'],
      [2.44, 2.36, 'down'],
      // A small step that is a large share of the rate is a change too.
      [0.01, 0.04, 'up'],
      [0.04, 0, 'down'],
    ])('compares %d with %d as %s', (first, latest, direction) => {
      expect(headline({ ...NOTHING, trend: trendOf(20, first, latest) })[0]).toMatchObject({ direction })
    })

    it('gives the counts when the rates differ but read the same with one decimal', () => {
      // 123 and 127 blunders in 50 games: 2.46 and 2.54 both read as 2.5.
      const comparison = { first: rates(2.46, 50), latest: rates(2.54, 50) }
      const trend: Trend = { ...trendOf(100), groupSize: 50, comparison }
      expect(headline({ ...NOTHING, trend })[0]).toEqual({
        kind: 'trend',
        text: '123 blunders in your first 50 games, 127 in your latest 50.',
        groupSize: 50,
        first: 2.46,
        latest: 2.54,
        firstBlunders: 123,
        latestBlunders: 127,
        direction: 'up',
      })
    })

    it('rounds halves up, so 1 and 3 blunders in 20 games do not read the same', () => {
      const comparison = { first: rates(0.05, 20), latest: rates(0.15, 20) }
      const trend: Trend = { ...trendOf(40), groupSize: 20, comparison }
      expect(headline({ ...NOTHING, trend })[0]).toMatchObject({
        text: 'Blunders per game: 0.1 in your first 20 games, 0.2 in your latest 20.',
        direction: 'up',
      })
    })

    it('says "1 blunder" in the singular', () => {
      // 1 blunder and none in 40 games: 0.025 and 0 both read as 0.0.
      const comparison = { first: rates(1 / 40, 40), latest: rates(0, 40) }
      const trend: Trend = { ...trendOf(80), groupSize: 40, comparison }
      expect(headline({ ...NOTHING, trend })[0]).toMatchObject({
        text: '1 blunder in your first 40 games, 0 in your latest 40.',
        direction: 'down',
      })
    })

    it('keeps the rates when they read the same and there is no change to speak of', () => {
      expect(headline({ ...NOTHING, trend: trendOf(20, 2, 2.04) })[0].text).toBe(
        'Blunders per game: 2.0 in your first 10 games, 2.0 in your latest 10.',
      )
    })

    it('shows the rates with one decimal and names the group size', () => {
      const trend: Trend = { ...trendOf(10, 2, 1 / 3), groupSize: 5 }
      expect(headline({ ...NOTHING, trend })[0].text).toBe(
        'Blunders per game: 2.0 in your first 5 games, 0.3 in your latest 5.',
      )
      expect(headline({ ...NOTHING, trend: { ...trendOf(2, 1, 0), groupSize: 1 } })[0].text).toBe(
        'Blunders per game: 1.0 in your first game, 0.0 in your latest.',
      )
    })

    it('asks for twice the group size', () => {
      expect(headline({ ...NOTHING, trend: { ...trendOf(3), groupSize: 4 } })[0]).toMatchObject({ games: 3, needed: 8 })
    })
  })

  it('never uses an em dash', () => {
    const items = [
      ...headline(NOTHING),
      ...headline({
        byLabel: breakdown(65, row('missed-discovered-attack', 12)),
        byClock: clocks(1, 1, 35, 3),
        trend: trendOf(20, 2.4, 1.6),
      }),
    ]
    expect(items.length).toBe(4)
    for (const item of items) expect(item.text).not.toMatch(/[\u2013\u2014]/)
  })
})
