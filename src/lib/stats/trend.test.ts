// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { byLabel, overview } from './gameStats'
import { DAY_MS, EMPTY, analysis, game, gamesWithBlunders, mistake, sevenGames } from './testHelpers'
import { trend } from './trend'
import type { StatsSource } from './types'

/** Two blunders in each of games 1 to 10, one in games 11 to 20, none after that. */
const fading = (n: number): number => (n <= 10 ? 2 : n <= 20 ? 1 : 0)

/** The groups as `[label, games, partial, blunders per game]`. */
function shape(source: StatsSource, groupSize?: number): [string, number, boolean, number][] {
  return trend(source, { groupSize }).groups.map((group) => [
    group.label,
    group.games,
    group.partial,
    group.blundersPerGame,
  ])
}

describe('trend', () => {
  it('has no groups and no comparison without games', () => {
    expect(trend(EMPTY)).toEqual({ groupSize: 10, games: 0, undatedGames: 0, fullGroups: 0, groups: [], labels: [] })
  })

  it('puts a single game in a partial group', () => {
    const stats = trend(gamesWithBlunders(1, fading))
    expect(stats.groups).toEqual([
      {
        key: 'games-1-1',
        label: 'Game 1',
        firstGame: 1,
        lastGame: 1,
        partial: true,
        games: 1,
        blunders: 2,
        mistakes: 0,
        mistakesOrWorse: 2,
        blundersPerGame: 2,
        mistakesOrWorsePerGame: 2,
        from: DAY_MS,
        to: DAY_MS,
      },
    ])
    expect(stats).toMatchObject({ games: 1, fullGroups: 0 })
    expect(stats.comparison).toBeUndefined()
  })

  it('keeps 9 games in one partial group', () => {
    const source = gamesWithBlunders(9, fading)
    expect(shape(source)).toEqual([['Games 1 to 9', 9, true, 2]])
    expect(trend(source).fullGroups).toBe(0)
    expect(trend(source).comparison).toBeUndefined()
  })

  it('makes one full group of 10 games, which is still no trend', () => {
    const source = gamesWithBlunders(10, fading)
    expect(shape(source)).toEqual([['Games 1 to 10', 10, false, 2]])
    expect(trend(source).fullGroups).toBe(1)
    expect(trend(source).comparison).toBeUndefined()
  })

  it('starts a partial group with the 11th game', () => {
    const source = gamesWithBlunders(11, fading)
    expect(shape(source)).toEqual([
      ['Games 1 to 10', 10, false, 2],
      ['Game 11', 1, true, 1],
    ])
    expect(trend(source).fullGroups).toBe(1)
    expect(trend(source).comparison).toBeUndefined()
  })

  it('compares the two groups once there are 20 games', () => {
    const stats = trend(gamesWithBlunders(20, fading))
    expect(stats.groups.map((group) => [group.key, group.games, group.partial, group.blundersPerGame])).toEqual([
      ['games-1-10', 10, false, 2],
      ['games-11-20', 10, false, 1],
    ])
    expect(stats.fullGroups).toBe(2)
    expect(stats.comparison).toEqual({
      first: {
        games: 10,
        blunders: 20,
        mistakes: 0,
        mistakesOrWorse: 20,
        blundersPerGame: 2,
        mistakesOrWorsePerGame: 2,
      },
      latest: {
        games: 10,
        blunders: 10,
        mistakes: 0,
        mistakesOrWorse: 10,
        blundersPerGame: 1,
        mistakesOrWorsePerGame: 1,
      },
    })
  })

  it('gives 25 games two full groups and a partial one, and compares with the latest 10 games', () => {
    const stats = trend(gamesWithBlunders(25, fading))
    expect(stats.groups.map((group) => [group.label, group.games, group.partial, group.blundersPerGame])).toEqual([
      ['Games 1 to 10', 10, false, 2],
      ['Games 11 to 20', 10, false, 1],
      ['Games 21 to 25', 5, true, 0],
    ])
    expect(stats.groups[2]).toMatchObject({ firstGame: 21, lastGame: 25, from: 21 * DAY_MS, to: 25 * DAY_MS })
    expect(stats.fullGroups).toBe(2)
    // The latest 10 games are games 16 to 25: one blunder each in games 16 to 20.
    expect(stats.comparison?.first).toMatchObject({ games: 10, blunders: 20, blundersPerGame: 2 })
    expect(stats.comparison?.latest).toMatchObject({ games: 10, blunders: 5, blundersPerGame: 0.5 })
  })

  it('orders the games by date whatever the order they are given in, and counts per label', () => {
    // In date order: g1 (5 moves counted with g2), g2, then g3 and g7.
    const stats = trend(sevenGames(), { groupSize: 2 })
    expect(stats.groups).toEqual([
      {
        key: 'games-1-2',
        label: 'Games 1 to 2',
        firstGame: 1,
        lastGame: 2,
        partial: false,
        games: 2,
        blunders: 3,
        mistakes: 2,
        mistakesOrWorse: 5,
        blundersPerGame: 1.5,
        mistakesOrWorsePerGame: 2.5,
        from: DAY_MS,
        to: 2 * DAY_MS,
      },
      {
        key: 'games-3-4',
        label: 'Games 3 to 4',
        firstGame: 3,
        lastGame: 4,
        partial: false,
        games: 2,
        blunders: 0,
        mistakes: 1,
        mistakesOrWorse: 1,
        blundersPerGame: 0,
        mistakesOrWorsePerGame: 0.5,
        from: 3 * DAY_MS,
        to: 4 * DAY_MS,
      },
    ])
    expect(stats.labels).toEqual([
      { key: 'missed-capture', label: 'Missed capture', total: 3, counts: [2, 1], perGame: [1, 0.5] },
      { key: 'missed-mate', label: 'Missed mate', total: 1, counts: [1, 0], perGame: [0.5, 0] },
      { key: 'missed-fork', label: 'Missed fork', total: 1, counts: [1, 0], perGame: [0.5, 0] },
      { key: 'other', label: 'Other', total: 2, counts: [2, 0], perGame: [1, 0] },
    ])
    expect(stats.comparison?.first.blundersPerGame).toBe(1.5)
    expect(stats.comparison?.latest.blundersPerGame).toBe(0)
  })

  it('divides a label count by the size of a partial group', () => {
    const source = gamesWithBlunders(3, () => 0)
    source.mistakes = [
      mistake('game001', 0, { labels: ['hung-piece'] }),
      mistake('game003', 0, { labels: ['hung-piece'] }),
      mistake('game003', 2, { labels: ['hung-piece'], severity: 'mistake' }),
    ]
    expect(trend(source, { groupSize: 2 }).labels).toEqual([
      { key: 'hung-piece', label: 'Hung piece', total: 3, counts: [1, 2], perGame: [0.5, 2] },
    ])
  })

  it('leaves games without a date out of the groups and says how many', () => {
    const source: StatsSource = {
      games: [
        game('b', { playedAt: 5 * DAY_MS }),
        game('a', { playedAt: 0 }),
        game('c', { playedAt: Number.NaN }),
        game('d', { playedAt: Number.POSITIVE_INFINITY }),
        game('e', { playedAt: 2 * DAY_MS }),
      ],
      analyses: ['a', 'b', 'c', 'd', 'e'].map((id) => analysis(id)),
      mistakes: [
        mistake('a', 0, { labels: ['hung-piece'] }),
        mistake('b', 0, { labels: ['missed-mate'] }),
        mistake('c', 0),
        mistake('d', 0),
      ],
    }
    const stats = trend(source, { groupSize: 1 })
    expect(stats).toMatchObject({ games: 2, undatedGames: 3, fullGroups: 2 })
    // Only e and then b: the three blunders of the undated games are not in any group.
    expect(stats.groups.map((group) => [group.label, group.blunders, group.from, group.to])).toEqual([
      ['Game 1', 0, 2 * DAY_MS, 2 * DAY_MS],
      ['Game 2', 1, 5 * DAY_MS, 5 * DAY_MS],
    ])
    expect(stats.labels).toEqual([
      { key: 'missed-mate', label: 'Missed mate', total: 1, counts: [0, 1], perGame: [0, 1] },
    ])
    expect(stats.comparison?.first.blunders).toBe(0)
    expect(stats.comparison?.latest.blunders).toBe(1)
    // The undated games still count everywhere else.
    expect(overview(source)).toMatchObject({ blunders: 4, games: { analysed: 5 } })
    expect(byLabel(source).total).toBe(4)
  })

  it('does not let undated games stand in for the first games of the comparison', () => {
    // 10 undated games with 5 blunders each, then 20 dated games with 1 each.
    const source = gamesWithBlunders(30, (n) => (n <= 10 ? 5 : 1))
    source.games = source.games.map((stored, index) => (index < 10 ? { ...stored, playedAt: 0 } : stored))
    const stats = trend(source)
    expect(stats).toMatchObject({ games: 20, undatedGames: 10, fullGroups: 2 })
    expect(stats.comparison?.first.blundersPerGame).toBe(1)
    expect(stats.comparison?.latest.blundersPerGame).toBe(1)
  })

  it('claims no comparison when undated games leave fewer than two full groups', () => {
    const source = gamesWithBlunders(20, fading)
    source.games[3] = { ...source.games[3], playedAt: 0 }
    expect(trend(source)).toMatchObject({ games: 19, undatedGames: 1, fullGroups: 1 })
    expect(trend(source).comparison).toBeUndefined()
  })

  it('leaves out games with an unknown side or a failed analysis', () => {
    const source = gamesWithBlunders(2, () => 1)
    source.games.push(game('x', { userColor: undefined }), game('y'))
    source.analyses.push(analysis('x'), analysis('y', 'failed'))
    source.mistakes.push(mistake('x', 0), mistake('y', 0))
    expect(trend(source)).toMatchObject({ games: 2, groups: [{ games: 2, blunders: 2 }] })
  })

  it.each([0, -3, 2.5, Number.NaN])('falls back to groups of 10 when asked for groups of %d', (groupSize) => {
    expect(trend(gamesWithBlunders(12, fading), { groupSize }).groupSize).toBe(10)
  })

  it('accepts groups of one game', () => {
    const stats = trend(gamesWithBlunders(2, (n) => n), { groupSize: 1 })
    expect(stats.groups.map((group) => [group.label, group.partial, group.blunders])).toEqual([
      ['Game 1', false, 1],
      ['Game 2', false, 2],
    ])
    expect(stats.comparison?.latest.blundersPerGame).toBe(2)
  })
})
