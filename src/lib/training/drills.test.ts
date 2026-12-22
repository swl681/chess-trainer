// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { BEFORE_BLUNDER_FEN } from '../__fixtures__/engine'
import { movesFromSan } from '../position'
import type { LabelledMistake } from '../store'
import { type DrillFixture, drillFixture, legals, scandinavian, scholars, scotch } from './drillFixtures'
import {
  buildDrills,
  concreteThreats,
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
    expect(findBetterMoveDrills(game, mistakes)).toEqual(expected)
  })

  it('builds drills for Black as the user', () => {
    const { game, mistakes } = scholars()
    expect(findBetterMoveDrills(game, mistakes)).toEqual([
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
    const { game, mistakes } = scandinavian('black')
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

  it('lists a mate in one first, for Black as the user', () => {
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
        // Qxf7# is mate. Bxf7+ wins a pawn.
        threats: ['h5f7', 'c4f7'],
      },
    ])
  })

  it('lists every capture that wins material, largest gain first', () => {
    const { game, mistakes } = legals()
    const [drill] = spotThreatDrills(game, mistakes)
    expect(drill.ply).toBe(9)
    expect(drill.fen).toBe(BEFORE_BXD1)
    // Two ways to win the bishop on g4, then two ways to win the pawn on f7.
    expect(drill.threats).toEqual(['d1g4', 'e5g4', 'c4f7', 'e5f7'])
  })

  it('needs the missed-threat or allowed-mate label', () => {
    const base = scandinavian()
    for (const labels of [[], ['hung-piece'], ['missed-capture', 'missed-fork']] as LabelledMistake['labels'][]) {
      const { game, mistakes } = withMistake(base, 24, { labels })
      expect(spotThreatDrills(game, mistakes)).toEqual([])
    }
    const { game, mistakes } = withMistake(base, 24, { labels: ['allowed-mate'] })
    expect(plies(spotThreatDrills(game, mistakes))).toEqual([24])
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
    expect(plies(spotThreatDrills(base.game, base.mistakes))).toEqual([9])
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
    expect(threats).not.toContain('h5e5')
    expect(threats).not.toContain('h5h7')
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
    expect(safeOrBlunderDrills(game, analysis, mistakes)).toEqual(expected)
  })

  it('finds the refutation of a hung piece without the engine', () => {
    const base = scotch()
    const stripped = withEval(base, 20, undefined)
    const [safe, blunder] = safeOrBlunderDrills(stripped.game, stripped.analysis, stripped.mistakes)
    expect(blunder).toMatchObject({ ply: 19, orientation: 'black', candidateSan: 'Bf5', refutationUci: 'd4f5' })
    expect(safe).toMatchObject({ ply: 15, orientation: 'black', candidateSan: 'Nxe4', isBlunder: false })
  })

  it('finds a mate in one without the engine', () => {
    const base = withEval(scholars(), 6, undefined)
    expect(safeOrBlunderDrills(base.game, base.analysis, base.mistakes)).toEqual([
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
    const drills = safeOrBlunderDrills(game, analysis, mistakes)
    expect(drills).toHaveLength(1)
    expect(drills[0]).toMatchObject({ ply: 9, candidateSan: 'Bxd1', isBlunder: true, refutationUci: 'c4f7' })
  })

  it('builds nothing when no refutation can be found', () => {
    const base = legals()
    for (const best of [undefined, 'c4c5', 'e8e7']) {
      const { game, analysis, mistakes } = withEval(base, 10, best)
      expect(safeOrBlunderDrills(game, analysis, mistakes), String(best)).toEqual([])
    }
    expect(safeOrBlunderDrills(base.game, undefined, base.mistakes)).toEqual([])
    expect(safeOrBlunderDrills(base.game, { ...base.analysis, gameId: 'other' }, base.mistakes)).toEqual([])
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
      expect(safeOrBlunderDrills(game, analysis, mistakes)).toEqual([])
    }
    const asMistake = withMistake(base, 20, { severity: 'mistake' })
    expect(plies(safeOrBlunderDrills(asMistake.game, asMistake.analysis, asMistake.mistakes))).toEqual([2, 20])
  })

  it('ranks safe moves: captures onto attacked squares, then quiet moves onto them, bigger pieces first', () => {
    const black = scotch()
    const pick = (fixture: DrillFixture, safePerBlunder: number) =>
      safeOrBlunderDrills(fixture.game, fixture.analysis, fixture.mistakes, { safePerBlunder })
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
      const safe = safeOrBlunderDrills(fixture.game, fixture.analysis, fixture.mistakes, { safePerBlunder: 9 }).filter(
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
    const drills = safeOrBlunderDrills(base.game, base.analysis, [inaccuracy, blunder])
    expect(drills.map((drill) => drill.candidateSan)).toEqual(['exd4', 'Bf5'])
  })

  it('does not offer a move as safe when the evaluation dropped or a mate was allowed', () => {
    const base = scotch()
    const pick = (evalAfter: object, safeMaxLoss?: number) => {
      const evals = base.analysis.evals.map((evaluation, at) => (at === 16 ? evalAfter : evaluation))
      return safeOrBlunderDrills(base.game, { ...base.analysis, evals }, base.mistakes, { safeMaxLoss })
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
    const drills = safeOrBlunderDrills(base.game, { ...base.analysis, evals }, base.mistakes)
    expect(drills.map((drill) => drill.candidateSan)).toEqual(['exd4', 'Bf5'])
  })

  it('does not offer a move as safe when it loses material, even if the evaluation held', () => {
    // 11. Bf4 puts the bishop where the queen takes it. Here nothing flags it and the evaluations are level.
    const base = scandinavian()
    const evals = base.analysis.evals.map(() => ({ cp: 20 }))
    const mistakes = base.mistakes
      .filter((mistake) => mistake.ply === 24)
      .map((mistake): LabelledMistake => ({ ...mistake, labels: ['hung-piece'] }))
    const drills = safeOrBlunderDrills(base.game, { ...base.analysis, evals }, mistakes, { safePerBlunder: 9 })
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
    const drills = safeOrBlunderDrills(base.game, base.analysis, [flagged], { safePerBlunder: 9 })
    for (const drill of drills) expect(validateDrill(drill)).toBeNull()
    expect(drills.map((drill) => [drill.ply, drill.candidateSan, drill.isBlunder])).toEqual([
      [3, 'exd4', false],
      [7, 'dxc3', true],
    ])
  })

  it('offers no safe moves without a complete analysis, and still builds the blunder', () => {
    const { game, analysis, mistakes } = scotch()
    const short = { ...analysis, evals: analysis.evals.slice(0, -1) }
    expect(plies(safeOrBlunderDrills(game, short, mistakes))).toEqual([19])
    expect(plies(safeOrBlunderDrills(game, undefined, mistakes))).toEqual([19])
  })

  it("builds nothing from the opponent's mistakes or without a user colour", () => {
    const { analysis, mistakes } = scotch()
    expect(safeOrBlunderDrills(scotch('white').game, analysis, mistakes)).toEqual([])
    expect(safeOrBlunderDrills(scotch('unknown').game, analysis, mistakes)).toEqual([])
  })
})

describe('buildDrills', () => {
  const fixtures = () => [scandinavian(), scandinavian('black'), scotch(), scholars(), legals()]

  it('builds all three kinds with ids made of kind, game and ply', () => {
    const drills = all(scandinavian())
    expect(drills.map((drill) => drill.id)).toEqual([
      'find-better-move:scandi01:20',
      'find-better-move:scandi01:24',
      'spot-threat:scandi01:24',
      'safe-or-blunder:scandi01:2',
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
