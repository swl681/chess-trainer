// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { byClock, byLabel, byMoveNumber, byPhase, bySpeed, clockKey, moveNumber, overview } from './gameStats'
import { EMPTY, FUTURE_LABEL, analysis, game, mistake, sevenGames } from './testHelpers'
import type { Breakdown, StatsSource } from './types'

/** The rows as `[key, count, blunders]`, which is quicker to read than objects. */
function compact(breakdown: Breakdown): [string, number, number][] {
  return breakdown.rows.map((row) => [row.key, row.count, row.blunders])
}

/** One analysed game with the user as White and the given mistakes. */
function oneGame(...mistakes: ReturnType<typeof mistake>[]): StatsSource {
  return { games: [game('g')], analyses: [analysis('g')], mistakes }
}

describe('overview', () => {
  it('counts the games by state', () => {
    expect(overview(sevenGames()).games).toEqual({ stored: 7, analysed: 4, sideUnknown: 1, failed: 1, notAnalysed: 1 })
  })

  it('counts the results from the side the user played, over all stored games', () => {
    // Wins: g1 as White and g6 as Black. Losses: g2 as Black and g5 as White.
    // Draw: g3. Other: g4 has no side, g7 has no result.
    expect(overview(sevenGames()).results).toEqual({ wins: 2, losses: 2, draws: 1, other: 2 })
  })

  it.each([
    ['white', '1-0', 'wins'],
    ['white', '0-1', 'losses'],
    ['black', '0-1', 'wins'],
    ['black', '1-0', 'losses'],
    ['white', '1/2-1/2', 'draws'],
    ['black', '1/2-1/2', 'draws'],
    ['black', '*', 'other'],
  ] as const)('counts a game as %s with result %s under %s', (userColor, result, outcome) => {
    const expected = { wins: 0, losses: 0, draws: 0, other: 0, [outcome]: 1 }
    const source: StatsSource = { games: [game('g', { userColor, result })], analyses: [], mistakes: [] }
    expect(overview(source).results).toEqual(expected)
  })

  it("counts only the user's own moves in analysed games with a known side", () => {
    const stats = overview(sevenGames())
    // Blunders: g1 ply 4, g2 plies 19 and 61. Mistakes: g1 ply 20, g2 ply 41, g7 ply 0.
    expect(stats.blunders).toBe(3)
    expect(stats.mistakes).toBe(3)
    expect(stats.inaccuracies).toBe(1)
    expect(stats.mistakesOrWorse).toBe(6)
  })

  it('divides by the analysed games, including the game without mistakes', () => {
    const stats = overview(sevenGames())
    expect(stats.blundersPerGame).toBe(0.75)
    expect(stats.mistakesOrWorsePerGame).toBe(1.5)
    expect(stats.gamesWithBlunder).toBe(2)
    expect(stats.shareOfGamesWithBlunder).toBe(0.5)
  })

  it('counts a game with two blunders once among the games with a blunder', () => {
    const stats = overview(oneGame(mistake('g', 2), mistake('g', 4)))
    expect(stats.blunders).toBe(2)
    expect(stats.gamesWithBlunder).toBe(1)
    expect(stats.shareOfGamesWithBlunder).toBe(1)
  })

  it("counts Black's moves when the user is Black", () => {
    const source: StatsSource = {
      games: [game('g', { userColor: 'black' })],
      analyses: [analysis('g')],
      mistakes: [mistake('g', 2), mistake('g', 3), mistake('g', 5, { severity: 'mistake' }), mistake('g', 6)],
    }
    expect(overview(source)).toMatchObject({ blunders: 1, mistakes: 1 })
  })

  it('counts a failed analysis as failed whatever the side, and leaves its mistakes out', () => {
    const source: StatsSource = {
      games: [game('a'), game('b', { userColor: undefined })],
      analyses: [analysis('a', 'failed'), analysis('b', '')],
      mistakes: [mistake('a', 0), mistake('b', 0)],
    }
    const stats = overview(source)
    expect(stats.games).toEqual({ stored: 2, analysed: 0, sideUnknown: 0, failed: 2, notAnalysed: 0 })
    expect(stats.mistakesOrWorse).toBe(0)
  })

  it('ignores mistakes and analyses of games that are not stored, and counts a repeated game once', () => {
    const source: StatsSource = {
      games: [game('g'), game('g')],
      analyses: [analysis('g'), analysis('gone')],
      mistakes: [mistake('g', 0), mistake('gone', 0)],
    }
    const stats = overview(source)
    expect(stats.games).toEqual({ stored: 1, analysed: 1, sideUnknown: 0, failed: 0, notAnalysed: 0 })
    expect(stats.results).toEqual({ wins: 1, losses: 0, draws: 0, other: 0 })
    expect(stats.blunders).toBe(1)
  })

  it('gives zeros for empty input', () => {
    expect(overview(EMPTY)).toEqual({
      games: { stored: 0, analysed: 0, sideUnknown: 0, failed: 0, notAnalysed: 0 },
      results: { wins: 0, losses: 0, draws: 0, other: 0 },
      blunders: 0,
      mistakes: 0,
      inaccuracies: 0,
      mistakesOrWorse: 0,
      blundersPerGame: 0,
      mistakesOrWorsePerGame: 0,
      gamesWithBlunder: 0,
      shareOfGamesWithBlunder: 0,
    })
  })
})

describe('byLabel', () => {
  it('counts a move under each of its labels, most frequent first and "Other" last', () => {
    const stats = byLabel(sevenGames())
    expect(stats.rows).toEqual([
      { key: 'missed-capture', label: 'Missed capture', count: 3, blunders: 1, mistakes: 2, share: 3 / 6 },
      // A tie in count and blunders: the order of MISTAKE_LABELS decides.
      { key: 'missed-mate', label: 'Missed mate', count: 1, blunders: 1, mistakes: 0, share: 1 / 6 },
      { key: 'missed-fork', label: 'Missed fork', count: 1, blunders: 1, mistakes: 0, share: 1 / 6 },
      // The move without labels and the move with a label from a newer version.
      { key: 'other', label: 'Other', count: 2, blunders: 1, mistakes: 1, share: 2 / 6 },
    ])
    expect(stats).toMatchObject({ total: 6, blunders: 3, mistakes: 3 })
  })

  it('keeps "Other" last even when it is the most frequent', () => {
    const stats = byLabel(oneGame(mistake('g', 0), mistake('g', 2), mistake('g', 4, { labels: ['hung-piece'] })))
    expect(compact(stats)).toEqual([
      ['hung-piece', 1, 1],
      ['other', 2, 2],
    ])
  })

  it('puts the label with more blunders first when the counts are equal', () => {
    const stats = byLabel(
      oneGame(
        mistake('g', 0, { labels: ['hung-piece'], severity: 'mistake' }),
        mistake('g', 2, { labels: ['missed-pin'] }),
      ),
    )
    expect(compact(stats)).toEqual([
      ['missed-pin', 1, 1],
      ['hung-piece', 1, 0],
    ])
  })

  it('counts a known label next to an unknown one under the known label only', () => {
    const stats = byLabel(oneGame(mistake('g', 0, { labels: [FUTURE_LABEL, 'missed-skewer'] })))
    expect(compact(stats)).toEqual([['missed-skewer', 1, 1]])
  })

  it('counts a label repeated on one move once', () => {
    const stats = byLabel(oneGame(mistake('g', 0, { labels: ['hung-piece', 'hung-piece'] })))
    expect(compact(stats)).toEqual([['hung-piece', 1, 1]])
  })

  it('leaves inaccuracies out', () => {
    const stats = byLabel(oneGame(mistake('g', 0, { severity: 'inaccuracy', labels: ['hung-piece'] })))
    expect(stats).toEqual({ rows: [], total: 0, blunders: 0, mistakes: 0 })
  })

  it('gives no rows for empty input', () => {
    expect(byLabel(EMPTY)).toEqual({ rows: [], total: 0, blunders: 0, mistakes: 0 })
  })
})

describe('byPhase', () => {
  it('counts per phase, with a missing phase under "Unknown"', () => {
    const stats = byPhase(sevenGames())
    expect(stats.rows).toEqual([
      { key: 'opening', label: 'Opening', count: 2, blunders: 1, mistakes: 1, share: 2 / 6 },
      { key: 'middlegame', label: 'Middlegame', count: 2, blunders: 1, mistakes: 1, share: 2 / 6 },
      { key: 'endgame', label: 'Endgame', count: 1, blunders: 0, mistakes: 1, share: 1 / 6 },
      { key: 'unknown', label: 'Unknown', count: 1, blunders: 1, mistakes: 0, share: 1 / 6 },
    ])
    expect(stats).toMatchObject({ total: 6, blunders: 3, mistakes: 3 })
  })

  it('always gives the three phases, and "Unknown" only when it has moves', () => {
    expect(compact(byPhase(EMPTY))).toEqual([
      ['opening', 0, 0],
      ['middlegame', 0, 0],
      ['endgame', 0, 0],
    ])
    expect(byPhase(EMPTY).rows.every((row) => row.share === 0)).toBe(true)
  })
})

describe('bySpeed', () => {
  it('counts games and moves per speed, fastest first and "Unknown" last', () => {
    const stats = bySpeed(sevenGames())
    expect(stats.rows).toEqual([
      {
        key: 'speed:bullet',
        speed: 'bullet',
        label: 'Bullet',
        games: 1,
        count: 1,
        blunders: 0,
        mistakes: 1,
        share: 1 / 6,
        blundersPerGame: 0,
        mistakesOrWorsePerGame: 1,
      },
      {
        key: 'speed:blitz',
        speed: 'blitz',
        label: 'Blitz',
        games: 1,
        count: 3,
        blunders: 2,
        mistakes: 1,
        share: 3 / 6,
        blundersPerGame: 2,
        mistakesOrWorsePerGame: 3,
      },
      {
        key: 'speed:rapid',
        speed: 'rapid',
        label: 'Rapid',
        games: 1,
        count: 2,
        blunders: 1,
        mistakes: 1,
        share: 2 / 6,
        blundersPerGame: 1,
        mistakesOrWorsePerGame: 2,
      },
      // The game without a speed, which also has no mistakes.
      {
        key: 'unknown',
        label: 'Unknown',
        games: 1,
        count: 0,
        blunders: 0,
        mistakes: 0,
        share: 0,
        blundersPerGame: 0,
        mistakesOrWorsePerGame: 0,
      },
    ])
    expect(stats).toMatchObject({ games: 4, total: 6, blunders: 3, mistakes: 3 })
  })

  it('divides by the games of the speed', () => {
    const source: StatsSource = {
      games: [game('a'), game('b'), game('c'), game('d', { speed: 'classical' })],
      analyses: [analysis('a'), analysis('b'), analysis('c'), analysis('d')],
      mistakes: [mistake('a', 0), mistake('a', 2), mistake('b', 0, { severity: 'mistake' })],
    }
    const [rapid, classical] = bySpeed(source).rows
    expect(rapid).toMatchObject({ key: 'speed:rapid', speed: 'rapid', games: 3, blunders: 2, count: 3 })
    expect(rapid.mistakesOrWorsePerGame).toBe(1)
    expect(rapid.blundersPerGame).toBeCloseTo(2 / 3, 12)
    expect(classical).toMatchObject({ key: 'speed:classical', games: 1, count: 0, blundersPerGame: 0 })
  })

  it('orders the Lichess speeds, then other speeds by name, then "Unknown"', () => {
    const speeds = [undefined, 'zebra', 'correspondence', 'classical', 'unknown', 'ultraBullet', 'armageddon', '']
    const source: StatsSource = {
      games: speeds.map((speed, index) => game(`g${index}`, { speed })),
      analyses: speeds.map((_, index) => analysis(`g${index}`)),
      mistakes: [],
    }
    expect(bySpeed(source).rows.map((row) => [row.key, row.label, row.games])).toEqual([
      ['speed:ultraBullet', 'Ultrabullet', 1],
      ['speed:classical', 'Classical', 1],
      ['speed:correspondence', 'Correspondence', 1],
      ['speed:armageddon', 'Armageddon', 1],
      // A stored speed called "unknown" keeps its own row, apart from the games without one.
      ['speed:unknown', 'Unknown', 1],
      ['speed:zebra', 'Zebra', 1],
      ['unknown', 'Unknown', 2],
    ])
    const keys = bySpeed(source).rows.map((row) => row.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(bySpeed(source).rows.at(-1)).not.toHaveProperty('speed')
  })

  it('gives no rows for empty input', () => {
    expect(bySpeed(EMPTY)).toEqual({ rows: [], total: 0, blunders: 0, mistakes: 0, games: 0 })
  })
})

describe('byMoveNumber', () => {
  it('works out the move number from the ply', () => {
    expect([0, 1, 2, 18, 19, 20, 21].map(moveNumber)).toEqual([1, 1, 2, 10, 10, 11, 11])
  })

  it('counts per stretch of the game', () => {
    // Plies 0, 4 and 19 are moves 1, 3 and 10. Ply 20 is move 11, ply 41 is
    // move 21 and ply 61 is move 31.
    const stats = byMoveNumber(sevenGames())
    expect(stats.rows).toEqual([
      { key: 'moves-1-10', label: 'Moves 1 to 10', count: 3, blunders: 2, mistakes: 1, share: 3 / 6 },
      { key: 'moves-11-20', label: 'Moves 11 to 20', count: 1, blunders: 0, mistakes: 1, share: 1 / 6 },
      { key: 'moves-21-30', label: 'Moves 21 to 30', count: 1, blunders: 0, mistakes: 1, share: 1 / 6 },
      { key: 'moves-31-plus', label: 'Move 31 and later', count: 1, blunders: 1, mistakes: 0, share: 1 / 6 },
    ])
    expect(stats).toMatchObject({ total: 6, blunders: 3, mistakes: 3 })
  })

  it.each([
    [18, 'moves-1-10'],
    [19, 'moves-1-10'],
    [20, 'moves-11-20'],
    [39, 'moves-11-20'],
    [40, 'moves-21-30'],
    [59, 'moves-21-30'],
    [60, 'moves-31-plus'],
    [300, 'moves-31-plus'],
  ])('puts ply %i in %s', (ply, key) => {
    const source: StatsSource = {
      games: [game('g', { userColor: ply % 2 === 0 ? 'white' : 'black' })],
      analyses: [analysis('g')],
      mistakes: [mistake('g', ply)],
    }
    expect(compact(byMoveNumber(source)).filter(([, count]) => count > 0)).toEqual([[key, 1, 1]])
  })

  it('always gives the four stretches', () => {
    expect(compact(byMoveNumber(EMPTY))).toEqual([
      ['moves-1-10', 0, 0],
      ['moves-11-20', 0, 0],
      ['moves-21-30', 0, 0],
      ['moves-31-plus', 0, 0],
    ])
  })
})

describe('byClock', () => {
  it('puts exactly 30 and exactly 120 seconds in the middle bucket', () => {
    expect([0, 29.99, 30, 30.01, 119.99, 120, 120.01, 9000].map(clockKey)).toEqual([
      'under-30s',
      'under-30s',
      '30s-to-2m',
      '30s-to-2m',
      '30s-to-2m',
      '30s-to-2m',
      'over-2m',
      'over-2m',
    ])
    expect(clockKey(undefined)).toBeUndefined()
    expect(clockKey(Number.NaN)).toBeUndefined()
  })

  it('counts per time left, with a missing clock under "Unknown"', () => {
    // 29.9 s is under 30. Exactly 30 s and exactly 120 s are in the middle.
    // 121 s and 500 s are more than 2 minutes.
    const stats = byClock(sevenGames())
    expect(stats.rows).toEqual([
      { key: 'under-30s', label: 'Under 30 seconds left', count: 1, blunders: 0, mistakes: 1, share: 1 / 6 },
      { key: '30s-to-2m', label: '30 seconds to 2 minutes left', count: 2, blunders: 1, mistakes: 1, share: 2 / 6 },
      { key: 'over-2m', label: 'More than 2 minutes left', count: 2, blunders: 1, mistakes: 1, share: 2 / 6 },
      { key: 'unknown', label: 'Unknown', count: 1, blunders: 1, mistakes: 0, share: 1 / 6 },
    ])
    expect(stats).toMatchObject({ total: 6, blunders: 3, mistakes: 3 })
  })

  it('always gives the three buckets, and "Unknown" only when it has moves', () => {
    expect(compact(byClock(EMPTY))).toEqual([
      ['under-30s', 0, 0],
      ['30s-to-2m', 0, 0],
      ['over-2m', 0, 0],
    ])
  })
})
