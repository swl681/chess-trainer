// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { BEFORE_BLUNDER_FEN } from '../__fixtures__/engine'
import type { PositionEval } from '../analysis/types'
import { winChance } from '../analysis/winChance'
import { movesFromSan } from '../position'
import type { LabelledMistake } from '../store'
import { type DrillFixture, drillFixture, legals, scandinavian, scholars, scotch } from './drillFixtures'
import {
  buildDrills,
  concreteThreats,
  engineMove,
  findBetterMoveDrills,
  safeOrBlunderDrills,
  spotThreatDrills,
  validateDrill,
} from './drills'
import type { Drill, FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill } from './types'

const BEFORE_BF4 = 'rn2kb1r/ppq2ppp/2p1pnb1/8/2B3P1/2NP1N1P/PPPBQP2/R3K2R w KQkq - 1 11'
const BEFORE_A3 = 'rn2kb1r/p4ppp/2p1pnb1/1p6/2B2qP1/2NP1N1P/PPP1QP2/R4RK1 w kq - 0 13'
const BEFORE_BXD1 = 'rn1qkbnr/ppp2p1p/3p2p1/4N3/2B1P1b1/2N5/PPPP1PPP/R1BQK2R b KQkq - 0 5'

/** The fixture with one mistake changed. */
function withMistake(fixture: DrillFixture, ply: number, change: Partial<LabelledMistake>): DrillFixture {
  const found = fixture.mistakes.some((mistake) => mistake.ply === ply)
  if (!found) throw new Error(`The fixture has no mistake at ply ${ply}`)
  return {
    ...fixture,
    mistakes: fixture.mistakes.map((mistake) => (mistake.ply === ply ? { ...mistake, ...change } : mistake)),
  }
}

/** The fixture with the evaluation of one position changed. */
function withEval(fixture: DrillFixture, index: number, best: string | undefined): DrillFixture {
  const evals = fixture.analysis.evals.map((evaluation, at) => {
    if (at !== index) return evaluation
    const { best: _dropped, ...rest } = evaluation
    return best === undefined ? rest : { ...rest, best }
  })
  return { ...fixture, analysis: { ...fixture.analysis, evals } }
}

/**
 * `safeOrBlunderDrills` without the rule that the position must stay calm.
 * The tests of the other rules for safe moves use games in which a blunder
 * follows a few moves later, so they switch that one rule off.
 */
const safeDrills: typeof safeOrBlunderDrills = (game, analysis, mistakes, options = {}) =>
  safeOrBlunderDrills(game, analysis, mistakes, { calmMovesAfter: 0, ...options })

const all = (fixture: DrillFixture) => buildDrills(fixture.game, fixture.analysis, fixture.mistakes)
const plies = (drills: Drill[]) => drills.map((drill) => drill.ply)

describe('the fixtures', () => {
  it('have the mistakes the tests rely on', () => {
    const summary = (fixture: DrillFixture) =>
      fixture.mistakes.map((m) => [m.ply, m.color, m.san, m.severity, m.labels.join(','), m.bestMove])
    expect(summary(scandinavian())).toEqual([
      [5, 'b', 'Qa5', 'mistake', '', 'd5d8'],
      [6, 'w', 'Bc4', 'mistake', '', undefined],
      [20, 'w', 'Bf4', 'blunder', 'hung-piece', 'e1a1'],
      [24, 'w', 'a3', 'mistake', 'missed-threat', 'c4b3'],
    ])
    expect(summary(scotch())).toEqual([[19, 'b', 'Bf5', 'blunder', 'hung-piece', 'e4g3']])
    expect(summary(scholars())).toEqual([[5, 'b', 'Nf6', 'blunder', 'allowed-mate,missed-threat', 'g7g6']])
    expect(summary(legals())).toEqual([
      [7, 'b', 'g6', 'blunder', '', 'g8f6'],
      [9, 'b', 'Bxd1', 'blunder', 'allowed-mate', 'd6e5'],
    ])
  })
})

describe('the replay of a game', () => {
  it('gives the builders the same moves as movesFromSan', () => {
    // Castling, captures, checks, a mate and both colours: the drills built
    // from the mistakes of `findMistakes` only exist when every position matches.
    for (const fixture of [scandinavian(), scotch(), scholars(), legals()]) {
      const played = movesFromSan(fixture.game.moves)
      for (const drill of all(fixture)) {
        expect(played[drill.ply].fenBefore).toBe(drill.fen)
        const san = drill.kind === 'find-better-move' ? drill.playedSan : drill.kind === 'safe-or-blunder' ? drill.candidateSan : null
        if (san !== null) expect(played[drill.ply].san).toBe(san)
      }
    }
  })

  it('builds nothing, without replaying, when the user has no flagged move', () => {
    const { game, analysis, mistakes } = scotch('white')
    // Even a game that cannot be replayed is no problem then.
    expect(buildDrills({ ...game, moves: 'e4 Qh7' }, analysis, mistakes)).toEqual([])
    expect(buildDrills({ ...game, moves: 'e4 Qh7', userColor: 'black' }, analysis, mistakes)).toEqual([])
    expect(buildDrills(game, analysis, [])).toEqual([])
  })
})

describe('findBetterMoveDrills', () => {
  it('builds one drill per mistake or blunder of the user that has a different legal best move', () => {
    const { game, mistakes } = scandinavian()
    const expected: FindBetterMoveDrill[] = [
      {
        kind: 'find-better-move',
        id: 'find-better-move:scandi01:20',
        gameId: 'scandi01',
        ply: 20,
        orientation: 'white',
        labels: ['hung-piece'],
        fen: BEFORE_BF4,
        playedUci: 'd2f4',
        playedSan: 'Bf4',
        // The stored best move is castling written as king takes rook.
        bestUci: 'e1c1',
      },
      {
        kind: 'find-better-move',
        id: 'find-better-move:scandi01:24',
        gameId: 'scandi01',
        ply: 24,
        orientation: 'white',
        labels: ['missed-threat'],
        fen: BEFORE_A3,
        playedUci: 'a2a3',
        playedSan: 'a3',
        bestUci: 'c4b3',
      },
    ]
    expect(findBetterMoveDrills(game, mistakes)).toMatchObject(expected)
    // What the analysis said before and after the move, for the explanation.
    expect(findBetterMoveDrills(game, mistakes)[0].evals).toEqual({ before: { cp: 20, best: 'e1a1' }, after: { cp: -350, best: 'c7f4' } })
  })

  it('builds drills for Black as the user', () => {
    const { game, mistakes } = scholars()
    expect(findBetterMoveDrills(game, mistakes)).toMatchObject([
      {
        kind: 'find-better-move',
        id: 'find-better-move:scholar1:5',
        gameId: 'scholar1',
        ply: 5,
        orientation: 'black',
        labels: ['allowed-mate', 'missed-threat'],
        fen: BEFORE_BLUNDER_FEN,
        playedUci: 'g8f6',
        playedSan: 'Nf6',
        bestUci: 'g7g6',
      },
    ])
  })

  it("builds nothing from the opponent's mistakes", () => {
    // As Black, the only flagged Black move is 3... Qa5.
    const { game, mistakes } = withMistake(scandinavian('black'), 5, { labels: ['missed-capture'] })
    expect(plies(findBetterMoveDrills(game, mistakes))).toEqual([5])
    // As White, that move gives nothing, and neither do Black's in the other games.
    expect(plies(findBetterMoveDrills(scandinavian().game, mistakes))).not.toContain(5)
    expect(findBetterMoveDrills(scholars('white').game, scholars().mistakes)).toEqual([])
    expect(findBetterMoveDrills(legals('white').game, legals().mistakes)).toEqual([])
  })

  it('builds nothing when the user colour is unknown', () => {
    const { game, mistakes } = scandinavian('unknown')
    expect(game.userColor).toBeUndefined()
    expect(findBetterMoveDrills(game, mistakes)).toEqual([])
  })

  it('skips a mistake without a best move, with the played move as best move, or with an illegal one', () => {
    const base = scandinavian()
    // 4. Bc4 (ply 6) is a mistake of the user with no best move.
    expect(base.mistakes.find((mistake) => mistake.ply === 6)?.bestMove).toBeUndefined()
    for (const bestMove of [undefined, 'd2f4', 'd2d5', 'e1e3', 'zz', 'e7e8q', 'c4b3q']) {
      const { game, mistakes } = withMistake(base, 20, { bestMove })
      expect(plies(findBetterMoveDrills(game, mistakes)), String(bestMove)).toEqual([24])
    }
  })

  it('skips inaccuracies', () => {
    const { game, mistakes } = withMistake(scandinavian(), 24, { severity: 'inaccuracy' })
    expect(plies(findBetterMoveDrills(game, mistakes))).toEqual([20])
  })

  it('skips a mistake that is not a move of this game', () => {
    const base = scandinavian()
    const other = scotch('white')
    expect(findBetterMoveDrills(other.game, base.mistakes)).toEqual([])
    const moved = withMistake(base, 20, { uci: 'd2e3', san: 'Be3' })
    expect(plies(findBetterMoveDrills(moved.game, moved.mistakes))).toEqual([24])
    expect(findBetterMoveDrills({ ...base.game, moves: 'e4 e5 Ke3' }, base.mistakes)).toEqual([])
  })

  it('builds one drill when a mistake is given twice', () => {
    const { game, mistakes } = scholars()
    expect(findBetterMoveDrills(game, [...mistakes, ...mistakes])).toHaveLength(1)
  })
})

describe('spotThreatDrills', () => {
  it('builds a drill for a missed threat, with the capture that was threatened', () => {
    const { game, mistakes } = scandinavian()
    const expected: SpotThreatDrill[] = [
      {
        kind: 'spot-threat',
        id: 'spot-threat:scandi01:24',
        gameId: 'scandi01',
        ply: 24,
        orientation: 'white',
        labels: ['missed-threat'],
        fen: BEFORE_A3,
        threatFen: 'rn2kb1r/p4ppp/2p1pnb1/1p6/2B2qP1/2NP1N1P/PPP1QP2/R4RK1 b kq - 0 13',
        threats: ['b5c4'],
      },
    ]
    expect(spotThreatDrills(game, mistakes)).toEqual(expected)
  })

  it('lists only the mate in one when there is one, for Black as the user', () => {
    const { game, mistakes } = scholars()
    expect(spotThreatDrills(game, mistakes)).toEqual([
      {
        kind: 'spot-threat',
        id: 'spot-threat:scholar1:5',
        gameId: 'scholar1',
        ply: 5,
        orientation: 'black',
        labels: ['allowed-mate', 'missed-threat'],
        fen: BEFORE_BLUNDER_FEN,
        threatFen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 3 3',
        // Qxf7# is the threat. Bxf7+ only wins a pawn and is not listed.
        threats: ['h5f7'],
      },
    ])
  })

  it('lists every capture that wins a piece, and no capture that wins only a pawn', () => {
    const { game, mistakes } = withMistake(legals(), 9, { labels: ['allowed-mate', 'missed-threat'] })
    const [drill] = spotThreatDrills(game, mistakes)
    expect(drill.ply).toBe(9)
    expect(drill.fen).toBe(BEFORE_BXD1)
    // Two ways to win the bishop on g4. The two ways to win the pawn on f7 are left out.
    expect(drill.threats).toEqual(['d1g4', 'e5g4'])
  })

  it('builds nothing for an allowed mate when no mate in one was there before the move', () => {
    // 5... Bxd1 allows a mate in two. Before it White could only win the bishop.
    const { game, mistakes } = legals()
    expect(mistakes.find((mistake) => mistake.ply === 9)?.labels).toEqual(['allowed-mate'])
    expect(spotThreatDrills(game, mistakes)).toEqual([])
  })

  it('builds nothing about an unrelated pawn for an allowed mate', () => {
    // 5... Qd8 lets 6. Qxf7# in. Before it White could only take the pawn on b5.
    const { game, mistakes } = drillFixture('unrelat1', 'e4 e5 Qh5 Nc6 Bc4 Qe7 Nc3 b5 a3 Qd8 Qxf7#', 'black', {
      9: { cp: 60, best: 'b5c4' },
      10: { mate: 1, best: 'h5f7' },
      11: { mate: 0 },
    })
    expect(mistakes.map((mistake) => [mistake.ply, mistake.san, mistake.labels])).toEqual([
      [9, 'Qd8', ['allowed-mate', 'missed-capture']],
    ])
    expect(spotThreatDrills(game, mistakes)).toEqual([])
    // Even as a missed threat, the pawn is not a threat worth a drill.
    const relabelled = mistakes.map((mistake): LabelledMistake => ({ ...mistake, labels: ['missed-threat'] }))
    expect(spotThreatDrills(game, relabelled)).toEqual([])
  })

  it('builds a drill for an allowed mate when the mate was already threatened', () => {
    const { game, mistakes } = withMistake(scholars(), 5, { labels: ['allowed-mate'] })
    expect(spotThreatDrills(game, mistakes).map((drill) => drill.threats)).toEqual([['h5f7']])
  })

  it('needs the missed-threat or allowed-mate label', () => {
    const base = scandinavian()
    for (const labels of [[], ['hung-piece'], ['missed-capture', 'missed-fork']] as LabelledMistake['labels'][]) {
      const { game, mistakes } = withMistake(base, 24, { labels })
      expect(spotThreatDrills(game, mistakes)).toEqual([])
    }
    // A capture threat is no drill for a mistake that is only an allowed mate.
    const { game, mistakes } = withMistake(base, 24, { labels: ['allowed-mate'] })
    expect(spotThreatDrills(game, mistakes)).toEqual([])
    const both = withMistake(base, 24, { labels: ['allowed-mate', 'missed-threat'] })
    expect(plies(spotThreatDrills(both.game, both.mistakes))).toEqual([24])
  })

  it('builds nothing when the opponent had no threat before the move', () => {
    // Before 11. Bf4 Black threatens nothing: the bishop is only lost through the move.
    const { game, mistakes } = withMistake(scandinavian(), 20, { labels: ['allowed-mate', 'missed-threat'] })
    expect(plies(spotThreatDrills(game, mistakes))).toEqual([24])
  })

  it('builds nothing when the user is in check', () => {
    const base = legals()
    const moves = new Chess()
    for (const san of base.game.moves.split(' ').slice(0, 11)) moves.move(san)
    expect(moves.isCheck()).toBe(true)
    const move = moves.move('Ke7')
    const inCheck: LabelledMistake = {
      ...base.mistakes[0],
      ply: 11,
      san: move.san,
      uci: move.lan,
      fenBefore: move.before,
      fenAfter: move.after,
      labels: ['allowed-mate', 'missed-threat'],
      bestMove: undefined,
    }
    expect(spotThreatDrills(base.game, [inCheck])).toEqual([])
    // The same record one move earlier, where Black is not in check, does give a drill.
    const earlier = withMistake(base, 9, { labels: ['allowed-mate', 'missed-threat'] })
    expect(plies(spotThreatDrills(earlier.game, earlier.mistakes))).toEqual([9])
  })

  it("builds nothing from the opponent's mistakes or without a user colour", () => {
    const { mistakes } = scholars()
    expect(spotThreatDrills(scholars('white').game, mistakes)).toEqual([])
    expect(spotThreatDrills(scholars('unknown').game, mistakes)).toEqual([])
  })
})

describe('concreteThreats', () => {
  it('is empty in a quiet position', () => {
    expect(concreteThreats(new Chess())).toEqual([])
  })

  it('does not list a capture that loses material', () => {
    // Qxe5+ would lose the queen to the knight. Qxh7 would lose it to the rook.
    const threats = concreteThreats(new Chess('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 3 3'))
    expect(threats).toEqual(['h5f7'])
  })

  it('lists a capture only when it wins at least two pawns', () => {
    const threats = (fen: string) => concreteThreats(new Chess(fen))
    // A rook for a rook.
    expect(threats('3rk3/8/8/8/8/8/8/3RK3 w - - 0 1')).toEqual([])
    // A free pawn.
    expect(threats('4k3/8/8/3p4/8/8/8/3RK3 w - - 0 1')).toEqual([])
    // A knight for a defended rook wins two.
    expect(threats('3rk3/8/4N3/8/8/8/8/4K3 w - - 0 1')).toEqual(['e6d8'])
    // A free knight.
    expect(threats('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1')).toEqual(['d1d5'])
  })

  it('lists only the mates when there is a mate, even next to a free rook', () => {
    // Ra8 is mate. Kxh2 would win the rook.
    expect(concreteThreats(new Chess('6k1/5ppp/8/8/8/8/R6r/R5K1 w - - 0 1'))).toEqual(['a2a8'])
  })
})

describe('findBetterMoveDrills, which mistakes are worth a drill', () => {
  /** Whether the hung bishop of the fixture still gives a drill after a change to its mistake. */
  const white = (change: Partial<LabelledMistake>) => {
    const { game, mistakes } = withMistake(scandinavian(), 20, change)
    return plies(findBetterMoveDrills(game, mistakes)).includes(20)
  }
  const black = (change: Partial<LabelledMistake>) => {
    const { game, mistakes } = withMistake(scotch(), 19, change)
    return plies(findBetterMoveDrills(game, mistakes)).includes(19)
  }

  /** White misses 2. Qh5+, a check that takes nothing. Flagged: 2. a3 (ply 2). */
  const whiteCheck = (change: Partial<LabelledMistake> = {}) => {
    const fixture = drillFixture('wcheck01', 'e4 f5 a3 a6 a4', 'white', { 2: { cp: 300, best: 'd1h5' } })
    const { game, mistakes } = withMistake(fixture, 2, { labels: [], ...change })
    return plies(findBetterMoveDrills(game, mistakes)).includes(2)
  }
  /** The same with colours turned round: Black misses 2... Qh4+. Flagged: 2... a6 (ply 3). */
  const blackCheck = (change: Partial<LabelledMistake> = {}) => {
    const fixture = drillFixture('bcheck01', 'f4 e5 a3 a6 a4', 'black', { 3: { cp: -300, best: 'd8h4' } })
    const { game, mistakes } = withMistake(fixture, 3, { labels: [], ...change })
    return plies(findBetterMoveDrills(game, mistakes)).includes(3)
  }

  it('builds a drill for a blunder with a label, whatever the best move', () => {
    // Castling long is neither a capture nor a check.
    expect(white({})).toBe(true)
    expect(white({ labels: ['missed-pin'] })).toBe(true)
    expect(black({})).toBe(true)
  })

  it('builds a drill for a blunder without a label only when the best move takes or gives check', () => {
    // Quiet best moves: castling long for White, a knight to f6 for Black.
    expect(white({ labels: [] })).toBe(false)
    expect(plies(findBetterMoveDrills(legals().game, legals().mistakes))).toEqual([9])
    // A capture: the knight takes on g3, the bishop on e6.
    expect(black({ labels: [] })).toBe(true)
    expect(white({ labels: [], bestMove: 'c4e6' })).toBe(true)
    // A check that takes nothing, and the same positions with a quiet best move.
    expect(whiteCheck()).toBe(true)
    expect(blackCheck()).toBe(true)
    expect(whiteCheck({ bestMove: 'g1f3' })).toBe(false)
    expect(blackCheck({ bestMove: 'g8f6' })).toBe(false)
    expect(whiteCheck({ bestMove: 'g1f3', labels: ['missed-fork'] })).toBe(true)
  })

  it('builds no drill in a position that was already lost, unless a piece or the king was given away', () => {
    // 376 centipawns down are just over a winning chance of 0.2 and 377 just under.
    expect(winChance({ cp: -376 }, 'w', 'w')).toBeGreaterThan(0.2)
    expect(winChance({ cp: -377 }, 'w', 'w')).toBeLessThan(0.2)
    const lostWhite = { evalBefore: { cp: -377 }, evalAfter: { cp: -900 } }
    const lostBlack = { evalBefore: { cp: 377 }, evalAfter: { cp: 900 } }
    expect(white({ ...lostWhite, labels: ['missed-pin'] })).toBe(false)
    expect(white({ evalBefore: { cp: -376 }, evalAfter: { cp: -900 }, labels: ['missed-pin'] })).toBe(true)
    expect(white({ ...lostWhite, evalBefore: { mate: -5 }, labels: ['missed-threat'] })).toBe(false)
    expect(black({ ...lostBlack, labels: ['missed-capture'] })).toBe(false)
    expect(black({ evalBefore: { cp: 376 }, evalAfter: { cp: 900 }, labels: ['missed-capture'] })).toBe(true)
    expect(blackCheck({ ...lostBlack })).toBe(false)
    // The same numbers with the sign turned round are a won position.
    expect(white({ evalBefore: { cp: 377 }, evalAfter: { cp: 0 }, labels: ['missed-pin'] })).toBe(true)
    expect(black({ evalBefore: { cp: -377 }, evalAfter: { cp: 0 }, labels: ['missed-capture'] })).toBe(true)
    // Dropping a piece or walking into mate is a drill even then.
    expect(white({ ...lostWhite, labels: ['hung-piece'] })).toBe(true)
    expect(white({ ...lostWhite, evalAfter: { mate: -1 }, labels: ['allowed-mate'] })).toBe(true)
    expect(black({ ...lostBlack, labels: ['hung-piece'] })).toBe(true)
    expect(black({ ...lostBlack, evalAfter: { mate: 1 }, labels: ['missed-threat', 'allowed-mate'] })).toBe(true)
  })

  it('builds a drill for a free capture that was missed in a position that stayed won', () => {
    expect(white({ evalAfter: { cp: 500 }, labels: ['hung-piece'] })).toBe(false)
    expect(white({ evalAfter: { cp: 500 }, labels: ['missed-capture'] })).toBe(true)
    expect(white({ evalAfter: { cp: 500 }, labels: ['missed-fork', 'missed-capture'] })).toBe(true)
    expect(black({ evalAfter: { cp: -500 }, labels: ['missed-threat'] })).toBe(false)
    expect(black({ evalAfter: { cp: -500 }, labels: ['missed-capture'] })).toBe(true)
    expect(black({ evalBefore: { mate: -6 }, evalAfter: { cp: -900 }, labels: ['missed-mate', 'missed-capture'] })).toBe(true)
  })

  it('builds a drill for a mistake only when it has a label', () => {
    expect(white({ severity: 'mistake' })).toBe(true)
    expect(white({ severity: 'mistake', labels: [] })).toBe(false)
    expect(white({ severity: 'mistake', labels: ['missed-fork'] })).toBe(true)
    expect(black({ severity: 'mistake' })).toBe(true)
    expect(black({ severity: 'mistake', labels: [] })).toBe(false)
    expect(white({ severity: 'inaccuracy' })).toBe(false)
    expect(black({ severity: 'inaccuracy', labels: ['hung-piece'] })).toBe(false)
  })

  it('builds no drill when the user was still clearly winning after the move', () => {
    // 298 centipawns are just under a winning chance of 0.75 and 299 just over.
    expect(winChance({ cp: 298 }, 'w', 'b')).toBeLessThan(0.75)
    expect(winChance({ cp: 299 }, 'w', 'b')).toBeGreaterThan(0.75)
    expect(white({ evalAfter: { cp: 298 } })).toBe(true)
    expect(white({ evalAfter: { cp: 299 } })).toBe(false)
    expect(white({ evalBefore: { cp: 900 }, evalAfter: { cp: 500 } })).toBe(false)
    expect(white({ evalBefore: { mate: 6 }, evalAfter: { mate: 9 } })).toBe(false)
    // The same numbers are bad news for White, so the drill stays.
    expect(white({ evalAfter: { cp: -299 } })).toBe(true)
    // Evaluations are from White's side: for Black the sign turns round.
    expect(black({ evalAfter: { cp: -298 } })).toBe(true)
    expect(black({ evalAfter: { cp: -299 } })).toBe(false)
    expect(black({ evalBefore: { mate: -6 }, evalAfter: { mate: -9 } })).toBe(false)
    expect(black({ evalAfter: { cp: 299 } })).toBe(true)
  })

  it('still builds a drill for a missed mate in one, or in two starting with a check, in a won position', () => {
    for (const evalAfter of [{ cp: 900 }, { mate: 7 }]) {
      // A mate in one is always asked for. The best moves here are quiet.
      expect(white({ evalBefore: { mate: 1 }, evalAfter })).toBe(true)
      expect(whiteCheck({ evalBefore: { mate: 1 }, evalAfter, bestMove: 'g1f3' })).toBe(false)
      expect(whiteCheck({ evalBefore: { mate: 1 }, evalAfter, bestMove: 'g1f3', labels: ['missed-mate'] })).toBe(true)
      // A mate in two only when it starts with a check.
      expect(white({ evalBefore: { mate: 2 }, evalAfter })).toBe(false)
      expect(white({ evalBefore: { mate: 2 }, evalAfter, bestMove: 'e2e6' })).toBe(true)
      expect(whiteCheck({ evalBefore: { mate: 2 }, evalAfter, labels: ['missed-mate'] })).toBe(true)
      expect(whiteCheck({ evalBefore: { mate: 2 }, evalAfter, labels: ['missed-mate'], bestMove: 'g1f3' })).toBe(false)
      // A longer mate never, check or not.
      expect(whiteCheck({ evalBefore: { mate: 3 }, evalAfter, labels: ['missed-mate'] })).toBe(false)
      expect(white({ evalBefore: { mate: 6 }, evalAfter })).toBe(false)
      // A mate for the other side before the move is no mate the user missed.
      expect(whiteCheck({ evalBefore: { mate: -2 }, evalAfter, labels: ['missed-mate'] })).toBe(false)
      expect(white({ evalBefore: { mate: 0 }, evalAfter })).toBe(false)
    }
    for (const evalAfter of [{ cp: -900 }, { mate: -7 }]) {
      expect(black({ evalBefore: { mate: -1 }, evalAfter })).toBe(true)
      // The knight takes on g3 without check.
      expect(black({ evalBefore: { mate: -2 }, evalAfter })).toBe(false)
      expect(blackCheck({ evalBefore: { mate: -2 }, evalAfter, labels: ['missed-mate'] })).toBe(true)
      expect(blackCheck({ evalBefore: { mate: -2 }, evalAfter, labels: ['missed-mate'], bestMove: 'g8f6' })).toBe(false)
      expect(blackCheck({ evalBefore: { mate: -3 }, evalAfter, labels: ['missed-mate'] })).toBe(false)
      expect(blackCheck({ evalBefore: { mate: 2 }, evalAfter, labels: ['missed-mate'] })).toBe(false)
    }
    // A long mate missed is still a drill when the win is gone with it.
    expect(white({ evalBefore: { mate: 6 }, evalAfter: { cp: 100 } })).toBe(true)
    expect(black({ evalBefore: { mate: -6 }, evalAfter: { cp: -100 } })).toBe(true)
  })

  /**
   * White can take on d5 from the second move on and never does. Flagged for
   * White: plies 2, 4, 6, 8, 10 and 12, each time a blunder with exd5 best.
   */
  const neverTakes = () => {
    const evals: Record<number, { cp: number; best?: string }> = {}
    for (const ply of [2, 4, 6, 8, 10, 12]) evals[ply] = { cp: 300, best: 'e4d5' }
    return drillFixture('repeat01', 'e4 d5 a3 a6 b3 b6 c3 c6 d3 h6 h3 g6 g3 f6 Nd2', 'white', evals)
  }

  it('keeps only the first of several drills in a row with the same answer', () => {
    const fixture = neverTakes()
    const white = fixture.mistakes.filter((mistake) => mistake.color === 'w')
    expect(white.map((mistake) => [mistake.ply, mistake.severity, mistake.bestMove])).toEqual(
      [2, 4, 6, 8, 10, 12].map((ply) => [ply, 'blunder', 'e4d5']),
    )
    // Ply 10 is 8 plies after the first drill and is left out, ply 12 is 10 after it.
    expect(plies(findBetterMoveDrills(fixture.game, fixture.mistakes))).toEqual([2, 12])
  })

  it('keeps a drill with another answer, and counts the distance from the drill that was kept', () => {
    // At ply 6 the bishop can also give check on b5.
    const other = withMistake(neverTakes(), 6, { bestMove: 'f1b5' })
    expect(plies(findBetterMoveDrills(other.game, other.mistakes))).toEqual([2, 6, 12])
    // Without the first mistake the second one is the drill, and ply 12 is within 8 plies of it.
    const fixture = neverTakes()
    const later = fixture.mistakes.filter((mistake) => mistake.ply !== 2)
    expect(plies(findBetterMoveDrills(fixture.game, later))).toEqual([4])
    // A mistake that gives no drill of its own (here an unlabelled mistake) hides nothing.
    const quiet = withMistake(neverTakes(), 2, { severity: 'mistake', labels: [] })
    expect(plies(findBetterMoveDrills(quiet.game, quiet.mistakes))).toEqual([4])
  })
})

describe('findBetterMoveDrills, the same answer from another square', () => {
  /**
   * Either knight can go to c3: the one from b1 at ply 4 and at ply 6, and
   * the one from e2 at ply 6. Flagged for White: plies 4 and 6.
   */
  const twoKnights = (later: string) => {
    const fixture = drillFixture('same0001', 'e4 d5 Ne2 a6 a3 b6 h3 c6 g3', 'white', {
      4: { cp: 300, best: 'b1c3' },
      6: { cp: 300, best: later },
    })
    const labelled = withMistake(withMistake(fixture, 4, { labels: ['missed-fork'] }), 6, { labels: ['missed-fork'] })
    return plies(findBetterMoveDrills(labelled.game, labelled.mistakes))
  }

  it('counts the same kind of piece to the same square as the same answer', () => {
    expect(twoKnights('b1c3')).toEqual([4])
    expect(twoKnights('e2c3')).toEqual([4])
  })

  it('keeps a drill for another piece to that square, or the same piece to another square', () => {
    expect(twoKnights('c2c3')).toEqual([4, 6])
    expect(twoKnights('e2f4')).toEqual([4, 6])
  })
})

describe('safeOrBlunderDrills, moves that are not offered as safe', () => {
  const safe = (fixture: DrillFixture, options = {}) =>
    safeOrBlunderDrills(fixture.game, fixture.analysis, fixture.mistakes, { safePerBlunder: 9, ...options })
      .filter((drill) => !drill.isBlunder)
      .map((drill) => drill.candidateSan)

  it('leaves out a move when one of the next two moves of the user is a mistake or a blunder', () => {
    // White: 2. exd5 is followed by the mistake 4. Bc4, and 10. g4 by the blunder 11. Bf4.
    expect(safe(scandinavian())).toEqual(['h3'])
    expect(safe(scandinavian(), { calmMovesAfter: 1 })).toEqual(['exd5', 'h3'])
    expect(safe(scandinavian(), { calmMovesAfter: 0 })).toEqual(['exd5', 'h3', 'g4'])
    // An inaccuracy does not count as trouble.
    expect(safe(withMistake(scandinavian(), 6, { severity: 'inaccuracy' }))).toEqual(['exd5', 'h3'])
    // Black: 8... Nxe4 is two moves before the blunder 10... Bf5, and 7... g5 three.
    expect(safe(scotch())).toEqual(['exd4', 'h6', 'g5'])
    expect(safe(scotch(), { calmMovesAfter: 1 })).toEqual(['exd4', 'h6', 'g5', 'Nxe4'])
    expect(safe(scotch(), { calmMovesAfter: 0 })).toEqual(['exd4', 'h6', 'g5', 'Nxe4', 'd5'])
    expect(safe(scotch(), { calmMovesAfter: Number.NaN })).toEqual(['exd4', 'h6', 'g5', 'Nxe4', 'd5'])
  })

  it('leaves out a move played while in check', () => {
    // 4. Be2 answers a check on a square the queen attacks. 6. Bh6 hangs the bishop.
    const fixture = drillFixture('check001', 'e4 d5 exd5 Qxd5 Nc3 Qe5+ Be2 Bg4 d4 Qe6 Bh6 Nxh6 Nf3', 'white', {
      10: { cp: 30, best: 'g1f3' },
      11: { cp: -350, best: 'g8h6' },
      12: { cp: -350 },
      13: { cp: -350 },
    })
    expect(fixture.mistakes.map((m) => [m.ply, m.san, m.severity, m.labels.join(',')])).toEqual([
      [10, 'Bh6', 'blunder', 'hung-piece'],
    ])
    const offered = safe(fixture, { calmMovesAfter: 0 })
    expect(offered).toContain('exd5')
    expect(offered).not.toContain('Be2')
  })
})

describe('safeOrBlunderDrills', () => {
  it('builds the blunder with its refutation and one safe move to match', () => {
    const { game, analysis, mistakes } = scandinavian()
    const expected: SafeOrBlunderDrill[] = [
      {
        kind: 'safe-or-blunder',
        id: 'safe-or-blunder:scandi01:2',
        gameId: 'scandi01',
        ply: 2,
        orientation: 'white',
        labels: [],
        fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        candidateUci: 'e4d5',
        candidateSan: 'exd5',
        isBlunder: false,
      },
      {
        kind: 'safe-or-blunder',
        id: 'safe-or-blunder:scandi01:20',
        gameId: 'scandi01',
        ply: 20,
        orientation: 'white',
        labels: ['hung-piece'],
        fen: BEFORE_BF4,
        candidateUci: 'd2f4',
        candidateSan: 'Bf4',
        isBlunder: true,
        refutationUci: 'c7f4',
      },
    ]
    expect(safeDrills(game, analysis, mistakes)).toMatchObject(expected)
  })

  it('finds the refutation of a hung piece without the engine', () => {
    const base = scotch()
    const stripped = withEval(base, 20, undefined)
    const [safe, blunder] = safeDrills(stripped.game, stripped.analysis, stripped.mistakes)
    expect(blunder).toMatchObject({ ply: 19, orientation: 'black', candidateSan: 'Bf5', refutationUci: 'd4f5' })
    expect(safe).toMatchObject({ ply: 15, orientation: 'black', candidateSan: 'Nxe4', isBlunder: false })
  })

  it('finds a mate in one without the engine', () => {
    const base = withEval(scholars(), 6, undefined)
    expect(safeDrills(base.game, base.analysis, base.mistakes)).toMatchObject([
      {
        kind: 'safe-or-blunder',
        id: 'safe-or-blunder:scholar1:5',
        gameId: 'scholar1',
        ply: 5,
        orientation: 'black',
        labels: ['allowed-mate', 'missed-threat'],
        fen: BEFORE_BLUNDER_FEN,
        candidateUci: 'g8f6',
        candidateSan: 'Nf6',
        isBlunder: true,
        refutationUci: 'h5f7',
      },
    ])
  })

  it("uses the engine's reply when the mate takes longer", () => {
    const { game, analysis, mistakes } = legals()
    const drills = safeDrills(game, analysis, mistakes)
    expect(drills).toHaveLength(1)
    expect(drills[0]).toMatchObject({ ply: 9, candidateSan: 'Bxd1', isBlunder: true, refutationUci: 'c4f7' })
  })

  it('builds nothing when no refutation can be found', () => {
    const base = legals()
    for (const best of [undefined, 'c4c5', 'e8e7']) {
      const { game, analysis, mistakes } = withEval(base, 10, best)
      expect(safeDrills(game, analysis, mistakes), String(best)).toEqual([])
    }
    expect(safeDrills(base.game, undefined, base.mistakes)).toEqual([])
    expect(safeDrills(base.game, { ...base.analysis, gameId: 'other' }, base.mistakes)).toEqual([])
  })

  it('needs a mistake or blunder labelled hung-piece or allowed-mate', () => {
    const base = scandinavian()
    const changes: Partial<LabelledMistake>[] = [
      { severity: 'inaccuracy' },
      { labels: [] },
      { labels: ['missed-threat', 'missed-capture'] },
    ]
    for (const change of changes) {
      const { game, analysis, mistakes } = withMistake(base, 20, change)
      expect(safeDrills(game, analysis, mistakes)).toEqual([])
    }
    const asMistake = withMistake(base, 20, { severity: 'mistake' })
    expect(plies(safeDrills(asMistake.game, asMistake.analysis, asMistake.mistakes))).toEqual([2, 20])
  })

  it('ranks safe moves: captures onto attacked squares, then quiet moves onto them, bigger pieces first', () => {
    const black = scotch()
    const pick = (fixture: DrillFixture, safePerBlunder: number) =>
      safeDrills(fixture.game, fixture.analysis, fixture.mistakes, { safePerBlunder })
        .filter((drill) => !drill.isBlunder)
        .map((drill) => drill.candidateSan)
    expect(pick(black, 1)).toEqual(['Nxe4'])
    expect(pick(black, 2)).toEqual(['exd4', 'Nxe4'])
    expect(pick(black, 3)).toEqual(['exd4', 'h6', 'Nxe4'])
    expect(pick(black, 9)).toEqual(['exd4', 'h6', 'g5', 'Nxe4', 'd5'])
    const white = scandinavian()
    expect(pick(white, 1)).toEqual(['exd5'])
    expect(pick(white, 9)).toEqual(['exd5', 'h3', 'g4'])
    expect(pick(white, 0)).toEqual([])
  })

  it('only offers unflagged moves of the user as safe', () => {
    for (const fixture of [scandinavian(), scotch()]) {
      const side = fixture.game.userColor === 'white' ? 0 : 1
      const flagged = new Set(fixture.mistakes.map((mistake) => mistake.ply))
      const safe = safeDrills(fixture.game, fixture.analysis, fixture.mistakes, { safePerBlunder: 9 }).filter(
        (drill) => !drill.isBlunder,
      )
      expect(safe.length).toBeGreaterThan(1)
      for (const drill of safe) {
        expect(drill.ply % 2).toBe(side)
        expect(flagged.has(drill.ply)).toBe(false)
        expect(drill.labels).toEqual([])
        expect(drill.refutationUci).toBeUndefined()
      }
    }
  })

  it('does not offer a move as safe once it is flagged, even as an inaccuracy of unknown kind', () => {
    const base = scotch()
    const blunder = base.mistakes[0]
    const move = new Chess('r1bqk2r/pppp1p2/2n2n1p/6p1/1b1NP3/2N3B1/PPP2PPP/R2QKB1R b KQkq - 1 8').move('Nxe4')
    const inaccuracy: LabelledMistake = {
      ...blunder,
      ply: 15,
      san: move.san,
      uci: move.lan,
      fenBefore: move.before,
      fenAfter: move.after,
      severity: 'inaccuracy',
      labels: [],
    }
    const drills = safeDrills(base.game, base.analysis, [inaccuracy, blunder])
    expect(drills.map((drill) => drill.candidateSan)).toEqual(['exd4', 'Bf5'])
  })

  it('does not offer a move as safe when the evaluation dropped or a mate was allowed', () => {
    const base = scotch()
    const pick = (evalAfter: object, safeMaxLoss?: number) => {
      const evals = base.analysis.evals.map((evaluation, at) => (at === 16 ? evalAfter : evaluation))
      return safeDrills(base.game, { ...base.analysis, evals }, base.mistakes, { safeMaxLoss })
        .filter((drill) => !drill.isBlunder)
        .map((drill) => drill.candidateSan)
    }
    expect(pick({ cp: -80 })).toEqual(['Nxe4'])
    // Seen from Black, +60 after the move is a drop of 40 centipawns: under an inaccuracy, over the limit.
    expect(pick({ cp: 60 })).toEqual(['exd4'])
    expect(pick({ cp: 60 }, 0.05)).toEqual(['Nxe4'])
    expect(pick({ mate: 3 })).toEqual(['exd4'])
    expect(pick({})).toEqual(['exd4'])
    // A mate for Black is no drop.
    expect(pick({ mate: -3 })).toEqual(['Nxe4'])
  })

  it('does not offer a move as safe when the opponent already had a forced mate', () => {
    const base = scotch()
    const evals = base.analysis.evals.map((evaluation, at) => (at === 15 ? { mate: 4 } : at === 16 ? { mate: 3 } : evaluation))
    const drills = safeDrills(base.game, { ...base.analysis, evals }, base.mistakes)
    expect(drills.map((drill) => drill.candidateSan)).toEqual(['exd4', 'Bf5'])
  })

  it('does not offer a move as safe when it loses material, even if the evaluation held', () => {
    // 11. Bf4 puts the bishop where the queen takes it. Here nothing flags it and the evaluations are level.
    const base = scandinavian()
    // Only 13. a3 loses the bishop on c4 by them.
    const evals = base.analysis.evals.map((_, at) => (at === 25 ? { cp: -650, best: 'b5c4' } : { cp: 20 }))
    const mistakes = base.mistakes
      .filter((mistake) => mistake.ply === 24)
      .map((mistake): LabelledMistake => ({ ...mistake, labels: ['hung-piece'] }))
    const drills = safeDrills(base.game, { ...base.analysis, evals }, mistakes, { safePerBlunder: 9 })
    expect(drills.map((drill) => [drill.candidateSan, drill.isBlunder, drill.refutationUci])).toEqual([
      ['exd5', false, undefined],
      ['h3', false, undefined],
      ['g4', false, undefined],
      ['a3', true, 'b5c4'],
    ])
  })

  it('does not offer a move as safe when it allows mate in one, even if the evaluation held', () => {
    // 5... cxb2 takes a pawn and loses nothing on b2, but allows 6. Qxf7#.
    const base = drillFixture('danish01', 'e4 e5 d4 exd4 Bc4 Nc6 c3 dxc3 Qf3 cxb2 Qxf7#', 'black', {})
    expect(base.mistakes).toEqual([])
    const move = movesFromSan(base.game.moves)[7]
    const flagged: LabelledMistake = {
      ...move,
      evalBefore: { cp: 20 },
      evalAfter: { cp: 200 },
      winChanceLoss: 0.16,
      severity: 'blunder',
      missedMate: false,
      allowedMate: false,
      labels: ['hung-piece'],
    }
    // 5. Nxc3 is the engine's reply, and White stands better after it.
    const evals = base.analysis.evals.map((evaluation, at) =>
      at === 8 ? { cp: 200, best: 'b1c3', pv: ['b1c3', 'f8b4'] } : evaluation,
    )
    const drills = safeDrills(base.game, { ...base.analysis, evals }, [flagged], { safePerBlunder: 9 })
    for (const drill of drills) expect(validateDrill(drill)).toBeNull()
    expect(drills.map((drill) => [drill.ply, drill.candidateSan, drill.isBlunder])).toEqual([
      [3, 'exd4', false],
      [7, 'dxc3', true],
    ])
  })

  describe('a move that leaves another piece to be taken', () => {
    const range = (from: number, to: number, cp: number) =>
      Object.fromEntries(Array.from({ length: to - from + 1 }, (_, at) => [from + at, { cp }]))
    // 7. Nf5 leaves the bishop on g5, which h6 attacks, to hxg5. White is a queen up, so the
    // winning chance hardly moves.
    const whiteMoves = 'e4 e5 Nf3 Qh4 Nxh4 Ba3 Nxa3 d6 d4 Nf6 Bg5 h6 Nf5 hxg5 Qh5 Rxh5 Nc4'
    // The same for Black: 7... Nf4 leaves the bishop on g4 to hxg4.
    const blackMoves = 'e4 e5 Qh5 Nf6 a3 Nxh5 Ba6 Nxa6 d3 d5 Nf3 Bg4 h3 Nf4 hxg4 Qh4 Rxh4 Nc5'
    // 8. Qh5 is the one blunder: the rook takes the queen.
    const queenLost = { cp: -150, best: 'h8h5', pv: ['h8h5', 'a3c4'] }
    const blackQueenLost = { cp: 150, best: 'h1h4', pv: ['h1h4', 'a6c5'] }
    const safeSans = (fixture: DrillFixture) =>
      safeDrills(fixture.game, fixture.analysis, fixture.mistakes, { safePerBlunder: 9 })
        .filter((drill) => !drill.isBlunder)
        .map((drill) => drill.candidateSan)

    it('is not offered as safe, for White', () => {
      const fixture = drillFixture('hangs0w', whiteMoves, 'white', {
        ...range(4, 5, 900),
        ...range(6, 12, 1300),
        ...range(13, 14, 950),
        ...range(15, 17, -150),
        15: queenLost,
      })
      const drills = safeDrills(fixture.game, fixture.analysis, fixture.mistakes)
      expect(drills.some((drill) => drill.isBlunder)).toBe(true)
      expect(safeSans(fixture)).not.toContain('Nf5')
      expect(safeSans(fixture)).toEqual(['Nxh4', 'Nxa3', 'd4'])
    })

    it('is not offered as safe, for Black', () => {
      const fixture = drillFixture('hangs0b', blackMoves, 'black', {
        ...range(4, 6, -900),
        ...range(7, 13, -1300),
        ...range(14, 15, -950),
        ...range(16, 18, 150),
        16: blackQueenLost,
      })
      const drills = safeDrills(fixture.game, fixture.analysis, fixture.mistakes)
      expect(drills.some((drill) => drill.isBlunder)).toBe(true)
      expect(safeSans(fixture)).not.toContain('Nf4')
      expect(safeSans(fixture)).toEqual(['Nxh5', 'Nxa6', 'd5'])
    })

    it('is not offered as safe even when the evaluation did not move at all', () => {
      // Only the queen blunder is flagged, and the evaluation stays put over the knight move.
      const white = drillFixture('hangs1w', whiteMoves, 'white', { ...range(4, 14, 1300), ...range(15, 17, -150), 15: queenLost })
      expect(white.mistakes.map((mistake) => mistake.san)).toEqual(['Qh4', 'Qh5'])
      expect(safeSans(white)).toEqual(['Nxh4', 'Nxa3', 'd4'])
      const black = drillFixture('hangs1b', blackMoves, 'black', { ...range(4, 15, -1300), ...range(16, 18, 150), 16: blackQueenLost })
      expect(black.mistakes.map((mistake) => mistake.san)).toEqual(['Qh4'])
      expect(safeSans(black)).toEqual(['Nxh5', 'Nxa6', 'd5'])
    })
  })

  it('does not offer a move as safe when it drops over 100 centipawns in a lopsided position', () => {
    const base = scotch()
    // 8... Nxe4 is Black's move at ply 15. For Black a higher evaluation is a drop.
    const pick = (before: number, after: number) => {
      const evals = base.analysis.evals.map((evaluation, at) =>
        at === 15 ? { cp: before } : at === 16 ? { cp: after } : evaluation,
      )
      return safeDrills(base.game, { ...base.analysis, evals }, base.mistakes, { safeMaxLoss: 1 })
        .filter((drill) => !drill.isBlunder)
        .map((drill) => drill.candidateSan)
    }
    expect(pick(-1300, -1100)).toEqual(['exd4'])
    expect(pick(-1300, -1199)).toEqual(['exd4'])
    expect(pick(-1300, -1200)).toEqual(['Nxe4'])
    expect(pick(-1300, -1500)).toEqual(['Nxe4'])
    // Lost positions count too, and so does a position that only becomes lopsided.
    expect(pick(1300, 1500)).toEqual(['exd4'])
    expect(pick(-650, -500)).toEqual(['exd4'])
    expect(pick(-500, -350)).toEqual(['Nxe4'])
    expect(pick(-600, -450)).toEqual(['Nxe4'])
    // With the sides swapped these would be gains for White, not drops for Black.
    expect(pick(-1100, -1300)).toEqual(['Nxe4'])
  })

  it('offers a move whose loss equals safeMaxLoss and not one just above it', () => {
    const base = scotch()
    const evals = base.analysis.evals.map((evaluation, at) => (at === 15 ? { cp: 20 } : at === 16 ? { cp: 60 } : evaluation))
    const loss = winChance({ cp: 20 }, 'b', 'b') - winChance({ cp: 60 }, 'b', 'w')
    expect(loss).toBeGreaterThan(0.02)
    const pick = (safeMaxLoss: number) =>
      safeDrills(base.game, { ...base.analysis, evals }, base.mistakes, { safeMaxLoss })
        .filter((drill) => !drill.isBlunder)
        .map((drill) => drill.candidateSan)
    expect(pick(loss)).toEqual(['Nxe4'])
    expect(pick(loss - 1e-9)).toEqual(['exd4'])
  })

  it('reads safePerBlunder as a whole number that is not negative', () => {
    const { game, analysis, mistakes } = scotch()
    const count = (safePerBlunder: number) =>
      safeDrills(game, analysis, mistakes, { safePerBlunder }).filter((drill) => !drill.isBlunder).length
    expect(count(2.9)).toBe(2)
    expect(count(0.9)).toBe(0)
    expect(count(-3)).toBe(0)
    // Not a finite number: the default of 1.
    expect(count(Number.NaN)).toBe(1)
    expect(count(Number.POSITIVE_INFINITY)).toBe(1)
    expect(count(Number.NEGATIVE_INFINITY)).toBe(1)
  })

  it('offers no safe moves without a complete analysis, and still builds the blunder', () => {
    const { game, analysis, mistakes } = scotch()
    const short = { ...analysis, evals: analysis.evals.slice(0, -1) }
    expect(plies(safeDrills(game, short, mistakes))).toEqual([19])
    expect(plies(safeDrills(game, undefined, mistakes))).toEqual([19])
  })

  it("builds nothing from the opponent's mistakes or without a user colour", () => {
    const { analysis, mistakes } = scotch()
    expect(safeDrills(scotch('white').game, analysis, mistakes)).toEqual([])
    expect(safeDrills(scotch('unknown').game, analysis, mistakes)).toEqual([])
  })
})

describe('buildDrills', () => {
  const fixtures = () => [
    scandinavian(),
    // The one Black mistake of this game has no label, which alone gives no drill.
    withMistake(scandinavian('black'), 5, { labels: ['missed-capture'] }),
    scotch(),
    scholars(),
    legals(),
  ]

  it('builds all three kinds with ids made of kind, game and ply', () => {
    const drills = all(scandinavian())
    expect(drills.map((drill) => drill.id)).toEqual([
      'find-better-move:scandi01:20',
      'find-better-move:scandi01:24',
      'spot-threat:scandi01:24',
      'safe-or-blunder:scandi01:14',
      'safe-or-blunder:scandi01:20',
    ])
    expect(all(scholars()).map((drill) => drill.id)).toEqual([
      'find-better-move:scholar1:5',
      'spot-threat:scholar1:5',
      'safe-or-blunder:scholar1:5',
    ])
  })

  it('builds only valid drills, with unique ids, for the side the user played', () => {
    for (const fixture of fixtures()) {
      const drills = all(fixture)
      expect(drills.length).toBeGreaterThan(0)
      expect(new Set(drills.map((drill) => drill.id)).size).toBe(drills.length)
      for (const drill of drills) {
        expect(validateDrill(drill), drill.id).toBeNull()
        expect(drill.orientation).toBe(fixture.game.userColor)
        expect(drill.gameId).toBe(fixture.game.id)
        expect(new Chess(drill.fen).turn()).toBe(fixture.game.userColor === 'white' ? 'w' : 'b')
      }
    }
  })

  it('gives the same drills every time and leaves its input alone', () => {
    for (const fixture of fixtures()) {
      const before = JSON.stringify(fixture)
      const first = all(fixture)
      expect(all(fixture)).toEqual(first)
      expect(buildDrills(fixture.game, fixture.analysis, [...fixture.mistakes].reverse())).toEqual(first)
      expect(JSON.stringify(fixture)).toBe(before)
    }
  })

  it('builds nothing when the user colour is unknown or the moves cannot be read', () => {
    const fixture = scandinavian('unknown')
    expect(all(fixture)).toEqual([])
    const known = scandinavian()
    expect(buildDrills({ ...known.game, moves: 'e4 e5 Qh8' }, known.analysis, known.mistakes)).toEqual([])
    expect(buildDrills(known.game, known.analysis, [])).toEqual([])
  })
})

describe('engineMove', () => {
  it('reads castling written as king takes rook, for both colours and both sides', () => {
    const uci = (fen: string, move: string) => {
      const found = engineMove(new Chess(fen), move)
      return found && found.from + found.to
    }
    const white = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'
    const black = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1'
    expect(uci(white, 'e1h1')).toBe('e1g1')
    expect(uci(white, 'e1a1')).toBe('e1c1')
    expect(uci(white, 'e1g1')).toBe('e1g1')
    expect(uci(black, 'e8h8')).toBe('e8g8')
    expect(uci(black, 'e8a8')).toBe('e8c8')
    // Not when castling is not allowed, and not for another piece.
    expect(uci('r3k2r/8/8/8/8/8/8/R3K2R w kq - 0 1', 'e1h1')).toBeUndefined()
    expect(uci(white, 'a1h1')).toBeUndefined()
    expect(uci(white, 'e1h4')).toBeUndefined()
  })
})

describe('validateDrill', () => {
  const drills = all(scandinavian())
  const better = drills.find((drill) => drill.kind === 'find-better-move') as FindBetterMoveDrill
  const threat = drills.find((drill) => drill.kind === 'spot-threat') as SpotThreatDrill
  const blunder = drills.find((drill) => drill.kind === 'safe-or-blunder' && drill.isBlunder) as SafeOrBlunderDrill
  const safe = drills.find((drill) => drill.kind === 'safe-or-blunder' && !drill.isBlunder) as SafeOrBlunderDrill

  it('accepts the drills it is given here', () => {
    for (const drill of [better, threat, blunder, safe]) expect(validateDrill(drill)).toBeNull()
  })

  it('rejects a drill with a wrong id, position or side', () => {
    expect(validateDrill({ ...better, id: 'find-better-move:scandi01:21' })).toMatch(/id/)
    expect(validateDrill({ ...better, id: 'spot-threat:scandi01:20' })).toMatch(/id/)
    expect(validateDrill({ ...better, fen: 'not a position' })).toMatch(/not a position/)
    expect(validateDrill({ ...better, orientation: 'black' })).toMatch(/not to move/)
    expect(validateDrill({ ...better, ply: 21, id: 'find-better-move:scandi01:21' })).toMatch(/ply/)
    // White to move while Black is in check cannot happen.
    const impossible = { ...better, fen: '4k3/8/8/8/8/8/8/4RK2 w - - 0 11' }
    expect(validateDrill(impossible)).toMatch(/in check/)
    const mated = { ...better, fen: 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4', ply: 7 }
    expect(validateDrill({ ...mated, orientation: 'black', id: 'find-better-move:scandi01:7' })).toMatch(/over/)
  })

  it('rejects a find-better-move drill with a bad move', () => {
    expect(validateDrill({ ...better, bestUci: 'e1a1' })).toMatch(/bestUci is not legal/)
    expect(validateDrill({ ...better, bestUci: 'd2f4' })).toMatch(/move played/)
    expect(validateDrill({ ...better, playedUci: 'd2d5' })).toMatch(/playedUci is not legal/)
    expect(validateDrill({ ...better, playedSan: 'Be3' })).toMatch(/playedSan/)
  })

  it('rejects a spot-threat drill with bad threats', () => {
    expect(validateDrill({ ...threat, threats: [] })).toMatch(/empty/)
    expect(validateDrill({ ...threat, threats: ['b5c4', 'b5c4'] })).toMatch(/repeated/)
    expect(validateDrill({ ...threat, threats: ['b5c4', 'c4b5'] })).toMatch(/threat is not legal: c4b5/)
    expect(validateDrill({ ...threat, threatFen: threat.fen })).toMatch(/threatFen/)
    // Black to move and in check: there is no position to show a threat in.
    const inCheck = {
      ...threat,
      fen: 'rn1qkbnr/ppp2B1p/3p2p1/4N3/4P3/2N5/PPPP1PPP/R1BbK2R b KQkq - 0 6',
      orientation: 'black' as const,
      ply: 11,
      id: 'spot-threat:scandi01:11',
    }
    expect(validateDrill(inCheck)).toMatch(/in check/)
  })

  it('rejects a safe-or-blunder drill with a bad move or refutation', () => {
    expect(validateDrill({ ...blunder, candidateUci: 'd2d5' })).toMatch(/candidateUci is not legal/)
    expect(validateDrill({ ...blunder, candidateSan: 'Be3' })).toMatch(/candidateSan/)
    expect(validateDrill({ ...blunder, refutationUci: undefined })).toMatch(/no refutation/)
    // Legal before the move, not after it.
    expect(validateDrill({ ...blunder, refutationUci: 'd2f4' })).toMatch(/refutationUci is not legal/)
    expect(validateDrill({ ...safe, refutationUci: 'd8d5' })).toMatch(/safe move has a refutation/)
    expect(validateDrill({ ...safe, labels: ['hung-piece'] })).toMatch(/safe move has labels/)
  })
})

describe('a missed mate in one with a slower mate left', () => {
  /** White has Qxf7# from move 4 on, and the engine names no best move. */
  const missed = (moves: string, evals: Parameters<typeof drillFixture>[3]) =>
    drillFixture('missed01', `e4 e5 Qh5 Nc6 Bc4 Nf6 ${moves}`, 'white', evals)

  it('gives a drill that asks for the mate', () => {
    const fixture = missed('d3 g6', { 5: { cp: 20, best: 'g7g6' }, 6: { mate: 1 }, 7: { mate: 4 }, 8: { mate: 4 } })
    const drills = findBetterMoveDrills(fixture.game, fixture.mistakes)
    expect(drills).toHaveLength(1)
    expect(drills[0]).toMatchObject({ ply: 6, playedSan: 'd3', bestUci: 'h5f7' })
    expect(drills[0].labels).toContain('missed-mate')
  })

  it('gives one drill when the same mate was missed twice in a row', () => {
    const evals = { 5: { mate: 1 }, 6: { mate: 1 }, 7: { mate: 4 }, 8: { mate: 1 }, 9: { mate: 4 } }
    const fixture = missed('d3 a6 a3', evals)
    const user = fixture.mistakes.filter((mistake) => mistake.color === 'w')
    expect(user.map((mistake) => [mistake.ply, mistake.missedMate])).toEqual([
      [6, true],
      [8, true],
    ])
    expect(plies(findBetterMoveDrills(fixture.game, user))).toEqual([6])
  })

  it('is not shown as a blunder with a refutation, because the win was still forced', () => {
    // Qg6 also leaves the queen to be taken.
    const blunders = (after: { mate: number } | { cp: number }) => {
      const fixture = missed('Qg6 hxg6', { 5: { mate: 1 }, 6: { mate: 1 }, 7: after, 8: after })
      expect(fixture.mistakes.find((mistake) => mistake.ply === 6)?.labels).toContain('hung-piece')
      return plies(safeOrBlunderDrills(fixture.game, fixture.analysis, fixture.mistakes))
    }
    expect(blunders({ mate: 4 })).toEqual([])
    expect(blunders({ cp: -800 })).toEqual([6])
  })
})

describe('buildDrills with practised drills to keep', () => {
  const ids = (fixture: DrillFixture, keep: string[] = []) =>
    buildDrills(fixture.game, fixture.analysis, fixture.mistakes, new Set(keep)).map((drill) => drill.id)
  /** Checks that `id` is built only when it is kept, next to the same other drills as before. */
  const keeps = (fixture: DrillFixture, id: string) => {
    const without = ids(fixture)
    expect(without).not.toContain(id)
    expect(ids(fixture, [id]).sort()).toEqual([...without, id].sort())
  }
  const never = (fixture: DrillFixture, id: string) => expect(ids(fixture, [id])).toEqual(ids(fixture))
  /** The fixture with one or more evaluations replaced and its mistakes left as they are. */
  const evaluated = (fixture: DrillFixture, change: Record<number, PositionEval>): DrillFixture => ({
    ...fixture,
    analysis: { ...fixture.analysis, evals: fixture.analysis.evals.map((old, index) => change[index] ?? old) },
  })

  it('keeps a better move that repeats an earlier answer', () => {
    const evals = { 5: { mate: 1 }, 6: { mate: 1 }, 7: { mate: 4 }, 8: { mate: 1 }, 9: { mate: 4 } }
    const fixture = drillFixture('missed01', 'e4 e5 Qh5 Nc6 Bc4 Nf6 d3 a6 a3', 'white', evals)
    const [first, second] = ['find-better-move:missed01:6', 'find-better-move:missed01:8']
    const better = (keep: string[] = []) => ids(fixture, keep).filter((id) => id.startsWith('find-better-move'))
    // One drill covers the mate that was missed twice: the practised one, whichever that is.
    expect(better()).toEqual([first])
    expect(better([first])).toEqual([first])
    expect(better([second])).toEqual([second])
    expect(better([second, first])).toEqual([first, second])
  })

  it('keeps a better move that would no longer be picked for what it teaches', () => {
    const id = 'find-better-move:scandi01:20'
    keeps(withMistake(scandinavian(), 20, { severity: 'mistake', labels: [] }), id)
    keeps(withMistake(scandinavian(), 20, { severity: 'inaccuracy' }), id)
    // Without a best move, or on a move that is not flagged any more, there is no question.
    never(withMistake(scandinavian(), 20, { bestMove: undefined }), id)
    const fixture = scandinavian()
    never({ ...fixture, mistakes: fixture.mistakes.filter((mistake) => mistake.ply !== 20) }, id)
  })

  it('keeps a threat that is on the board, whatever the labels', () => {
    keeps(withMistake(scandinavian(), 24, { labels: [] }), 'spot-threat:scandi01:24')
    never(scandinavian(), 'spot-threat:scandi01:6')
  })

  it('keeps a blunder that counts as an inaccuracy now, as long as it still hangs a piece', () => {
    const id = 'safe-or-blunder:scandi01:20'
    const inaccuracy = withMistake(scandinavian(), 20, { severity: 'inaccuracy' })
    keeps(inaccuracy, id)
    never(withMistake(inaccuracy, 20, { labels: [] }), id)
  })

  it('keeps a safe move that was not picked, whatever its rank and what follows', () => {
    // 6. d3 (ply 8) is quiet and no opponent piece looks at it.
    keeps(scandinavian(), 'safe-or-blunder:scandi01:8')
    // The fixture picks one safe move. The others that pass are kept on top of it.
    const picked = ids(scandinavian()).filter((id) => id.startsWith('safe-or-blunder') && !id.endsWith(':20'))
    expect(picked).toHaveLength(1)
    const other = ['safe-or-blunder:scandi01:2', 'safe-or-blunder:scandi01:18'].find((id) => !picked.includes(id))!
    keeps(scandinavian(), other)
    // Also in a game without any blunder to go with it.
    const fixture = scandinavian()
    const calm = { ...fixture, mistakes: fixture.mistakes.filter((mistake) => mistake.ply === 24) }
    keeps(calm, 'safe-or-blunder:scandi01:2')
  })

  it('does not keep a safe move that is not safe', () => {
    const id = 'safe-or-blunder:scandi01:8'
    // Just under the loss of an inaccuracy is still fine, and at it is not.
    keeps(evaluated(scandinavian(), { 9: { cp: -30 } }), id)
    never(evaluated(scandinavian(), { 9: { cp: -40 } }), id)
    never(evaluated(scandinavian(), { 9: { mate: -5 } }), id)
    // In a lopsided position the pawns count, unless there was nothing better.
    never(evaluated(scandinavian(), { 8: { cp: -1000 }, 9: { cp: -1150 } }), id)
    keeps(evaluated(scandinavian(), { 8: { cp: -1000, best: 'd2d3' }, 9: { cp: -1150 } }), id)
    // 11. Bf4 hangs a bishop, so it is not safe even if no mistake was stored for it.
    const fixture = evaluated(scandinavian(), { 21: { cp: 20 } })
    const unflagged = { ...fixture, mistakes: fixture.mistakes.filter((mistake) => mistake.ply !== 20) }
    never(unflagged, 'safe-or-blunder:scandi01:20')
  })
})
