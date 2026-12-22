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

function rates(blundersPerGame: number): GameGroupNumbers {
  return { games: 10, blunders: 0, mistakes: 0, mistakesOrWorse: 0, blundersPerGame, mistakesOrWorsePerGame: 0 }
}

/** A trend of `games` games in groups of 10, with a comparison when the rates are given. */
function trendOf(games: number, first?: number, latest?: number): Trend {
  const trend: Trend = { groupSize: 10, games, fullGroups: Math.floor(games / 10), groups: [], labels: [] }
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
        text: 'Your most common mistake: missed captures, 12 of your 65 blunders and mistakes.',
        label: 'missed-capture',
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
      expect(item.text).toBe('Your most common mistake: missed mates, 4 of your 9 blunders and mistakes.')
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
      // Both are shown as 2.4, so no change is claimed.
      [2.44, 2.36, 'flat'],
      [0, 0, 'flat'],
    ])('compares %d with %d as %s', (first, latest, direction) => {
      expect(headline({ ...NOTHING, trend: trendOf(20, first, latest) })[0]).toMatchObject({ direction })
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
