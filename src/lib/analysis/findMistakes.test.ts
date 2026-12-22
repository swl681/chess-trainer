// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { movesFromSan, type PlayedMove } from '../position'
import { findMistakes } from './findMistakes'
import type { PositionEval } from './types'

/** One move played from a given position, as a one-move game. */
function moveFrom(fen: string, san: string): PlayedMove[] {
  const chess = new Chess(fen)
  const move = chess.move(san)
  return [
    {
      ply: 0,
      fenBefore: move.before,
      fenAfter: move.after,
      san: move.san,
      uci: move.from + move.to + (move.promotion ?? ''),
      color: move.color,
    },
  ]
}

const cps = (...values: number[]): PositionEval[] => values.map((cp) => ({ cp }))

describe('findMistakes: hung pieces', () => {
  it('flags a queen hung by White as a blunder', () => {
    // 3. Qg5 puts the queen where the d8 queen takes it for nothing.
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5')
    const evals: PositionEval[] = [{ cp: 20 }, { cp: 25 }, { cp: 30 }, { cp: -40 }, { cp: -25, best: 'f1c4' }, { cp: -880 }]

    const flagged = findMistakes(moves, evals)

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toEqual({
      ply: 4,
      color: 'w',
      san: 'Qg5',
      uci: 'h5g5',
      fenBefore: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3',
      fenAfter: 'r1bqkbnr/pppp1ppp/2n5/4p1Q1/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 3 3',
      evalBefore: { cp: -25, best: 'f1c4' },
      evalAfter: { cp: -880 },
      bestMove: 'f1c4',
      winChanceLoss: expect.any(Number),
      severity: 'blunder',
      missedMate: false,
      allowedMate: false,
    })
    // From about 48% to about 4%.
    expect(flagged[0].winChanceLoss).toBeCloseTo(0.4391, 3)
  })

  it('flags a queen hung by Black as a blunder: a rising evaluation is bad for Black', () => {
    // 3... Qc4 puts the queen where the f1 bishop takes it.
    const moves = movesFromSan('e4 d5 exd5 Qxd5 Nc3 Qc4')
    const evals = cps(20, 25, 60, 55, 50, 65, 870)

    const flagged = findMistakes(moves, evals)

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({ ply: 5, color: 'b', san: 'Qc4', uci: 'd5c4', severity: 'blunder' })
    expect(flagged[0].winChanceLoss).toBeGreaterThan(0.4)
    expect(flagged[0]).not.toHaveProperty('bestMove')
  })

  it('does not flag Black when the evaluation falls, which is good for Black', () => {
    // White hangs the queen on ply 4. Black takes it on ply 5 and must not be blamed for the swing.
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5 Qxg5')
    const evals = cps(20, 25, 30, -40, -25, -880, -890)

    expect(findMistakes(moves, evals).map((move) => move.ply)).toEqual([4])
  })
})

describe('findMistakes: moves that are fine', () => {
  it('does not flag quiet good moves', () => {
    const moves = movesFromSan('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6')
    const evals = cps(20, 30, 25, 35, 28, 30, 40, 32, 38)

    expect(findMistakes(moves, evals)).toEqual([])
  })

  it('does not flag a move that improves the position', () => {
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5 Qxg5')
    const evals = cps(20, 25, 30, -40, -25, -880, -890)

    expect(findMistakes(moves, evals, { color: 'b' })).toEqual([])
  })

  it('does not flag a small drop below the inaccuracy threshold', () => {
    // 2. Qh5 costs White about 6 points of winning chance.
    const moves = movesFromSan('e4 e5 Qh5')
    expect(findMistakes(moves, cps(20, 25, 30, -40))).toEqual([])
  })

  it('does not flag a further loss in a position that was already lost', () => {
    // White is a queen down and gives up a knight as well: -900 to -1500.
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5 Qxg5 Nf3 Qxg2 Nxe5')
    const evals = cps(20, 25, 30, -40, -25, -880, -890, -900, -900, -1500)

    const flagged = findMistakes(moves, evals, { color: 'w' })

    expect(flagged.map((move) => move.san)).toEqual(['Qg5'])
  })

  it('does not flag the engine best move even when the evaluation drops after it', () => {
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5')
    const evals = cps(20, 25, 30, -40, -25, -880)

    expect(findMistakes(moves, evals)).toHaveLength(1)
    evals[4].best = 'h5g5'
    expect(findMistakes(moves, evals)).toEqual([])
  })

  it('treats castling written as king takes rook as the same move', () => {
    const moves = movesFromSan('e4 e5 Nf3 Nc6 Bc4 Bc5 O-O')
    const evals = cps(20, 25, 30, 25, 30, 25, 30, -400)

    expect(findMistakes(moves, evals)).toHaveLength(1)
    evals[6].best = 'e1h1'
    expect(findMistakes(moves, evals)).toEqual([])
    evals[6].best = 'e1g1'
    expect(findMistakes(moves, evals)).toEqual([])
    evals[6].best = 'e1a1'
    expect(findMistakes(moves, evals)).toHaveLength(1)
  })
})

describe('findMistakes: severity', () => {
  const moves = movesFromSan('e4')

  it('grades the drop in winning chance as Lichess does', () => {
    // From an even position: -100 loses 9 points, -150 loses 13, -300 loses 25, -600 loses 40.
    expect(findMistakes(moves, cps(0, -100))).toEqual([])
    expect(findMistakes(moves, cps(0, -150))[0].severity).toBe('inaccuracy')
    expect(findMistakes(moves, cps(0, -300))[0].severity).toBe('mistake')
    expect(findMistakes(moves, cps(0, -600))[0].severity).toBe('blunder')
  })

  it('reports the size of the drop', () => {
    expect(findMistakes(moves, cps(0, -300))[0].winChanceLoss).toBeCloseTo(0.2512, 3)
  })

  it('judges by winning chance, not by centipawns', () => {
    // The same 300 centipawns matter much less when White is far ahead.
    expect(findMistakes(moves, cps(900, 600))).toEqual([])
    expect(findMistakes(moves, cps(150, -150))[0].severity).toBe('mistake')
  })

  it('takes the thresholds as options', () => {
    const evals = cps(0, -150)
    expect(findMistakes(moves, evals, { inaccuracy: 0.15 })).toEqual([])
    expect(findMistakes(moves, evals, { mistake: 0.12 })[0].severity).toBe('mistake')
    expect(findMistakes(moves, evals, { mistake: 0.12, blunder: 0.13 })[0].severity).toBe('blunder')
  })
})

describe('findMistakes: mates', () => {
  it('flags a missed mate in one as a blunder when the win is gone', () => {
    // 4. Qxf7# was there. 4. d3 lets Black take the queen.
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Bc4 Nf6 d3')
    const evals: PositionEval[] = [
      { cp: 20 },
      { cp: 25 },
      { cp: 30 },
      { cp: -40 },
      { cp: -25 },
      { cp: -30 },
      { mate: 1, best: 'h5f7' },
      { cp: -850 },
    ]

    const flagged = findMistakes(moves, evals, { color: 'w' })

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({
      ply: 6,
      san: 'd3',
      bestMove: 'h5f7',
      severity: 'blunder',
      missedMate: true,
      allowedMate: false,
    })
    expect(flagged[0].winChanceLoss).toBeCloseTo(0.9581, 3)
  })

  it('flags a missed mate as a mistake when the mover is still clearly winning', () => {
    // Ra8# is mate on the back rank. Qd2 keeps a queen and rook against bare pawns.
    const moves = moveFrom('6k1/5ppp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1', 'Qd2')
    const evals: PositionEval[] = [{ mate: 1, best: 'a1a8' }, { cp: 1400 }]

    const flagged = findMistakes(moves, evals)

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({ severity: 'mistake', missedMate: true, allowedMate: false, bestMove: 'a1a8' })
    // Too small to be flagged on the winning chance alone.
    expect(flagged[0].winChanceLoss).toBeLessThan(0.1)
  })

  it('uses the clearly winning option to grade a missed mate', () => {
    const moves = moveFrom('6k1/5ppp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1', 'Qd2')
    // +400 is about 81% for White: clearly winning by default, not when 90% is asked for.
    const evals: PositionEval[] = [{ mate: 1 }, { cp: 400 }]

    expect(findMistakes(moves, evals)[0].severity).toBe('mistake')
    expect(findMistakes(moves, evals, { clearlyWinning: 0.9 })[0].severity).toBe('blunder')
    expect(findMistakes(moves, evals, { clearlyWinning: 0.8 })[0].severity).toBe('mistake')
  })

  it('never grades a missed mate below what the lost winning chance alone gives', () => {
    const moves = moveFrom('6k1/5ppp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1', 'Qd2')
    // +200 is about 68%: the drop of 32 points is a blunder even if 60% counts as clearly winning.
    expect(findMistakes(moves, [{ mate: 1 }, { cp: 200 }], { clearlyWinning: 0.6 })[0].severity).toBe('blunder')
  })

  it('does not flag a slower mate as missed', () => {
    const moves = moveFrom('6k1/5ppp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1', 'Qd2')
    expect(findMistakes(moves, [{ mate: 1 }, { mate: 3 }])).toEqual([])
  })

  it('does not flag delivering checkmate', () => {
    const moves = moveFrom('6k1/5ppp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1', 'Ra8#')
    // No best move recorded, so only the evaluations can clear the move.
    expect(findMistakes(moves, [{ mate: 1 }, { mate: 0 }])).toEqual([])
  })

  it('does not flag Black delivering checkmate', () => {
    const moves = movesFromSan('f3 e5 g4 Qh4#')
    const evals: PositionEval[] = [{ cp: 20 }, { cp: -60 }, { cp: -50 }, { mate: -1 }, { mate: 0 }]

    expect(findMistakes(moves, evals, { color: 'b' })).toEqual([])
  })

  it('flags a missed mate by Black, where the mate count is negative', () => {
    // Black can play Qh4# and plays d5 instead.
    const moves = movesFromSan('f3 e5 g4 d5')
    const evals: PositionEval[] = [{ cp: 20 }, { cp: -60 }, { cp: -50 }, { mate: -1, best: 'd8h4' }, { cp: -180 }]

    const flagged = findMistakes(moves, evals, { color: 'b' })

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({ ply: 3, color: 'b', missedMate: true, allowedMate: false, severity: 'blunder' })
  })

  it('flags a move that allows mate in one, by White', () => {
    // Fool's Mate: 2. g4 allows Qh4#.
    const moves = movesFromSan('f3 e5 g4')
    const evals: PositionEval[] = [{ cp: 20 }, { cp: -60 }, { cp: -50, best: 'e2e4' }, { mate: -1 }]

    const flagged = findMistakes(moves, evals)

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({
      ply: 2,
      color: 'w',
      san: 'g4',
      severity: 'blunder',
      allowedMate: true,
      missedMate: false,
      bestMove: 'e2e4',
    })
    expect(flagged[0].winChanceLoss).toBeCloseTo(0.454, 3)
  })

  it('flags a move that allows mate in one, by Black', () => {
    // 3... Nf6 allows Qxf7#.
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Bc4 Nf6')
    const evals: PositionEval[] = [{ cp: 20 }, { cp: 25 }, { cp: 30 }, { cp: -40 }, { cp: -25 }, { cp: -30 }, { mate: 1 }]

    const flagged = findMistakes(moves, evals)

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({ ply: 5, color: 'b', allowedMate: true, missedMate: false, severity: 'blunder' })
  })

  it('flags allowing a mate as a blunder even from a lost position', () => {
    // The winning chance barely moves, but walking into mate is always flagged.
    const moves = movesFromSan('f3 e5 g4')
    const flagged = findMistakes(moves, [{ cp: 20 }, { cp: -60 }, { cp: -950 }, { mate: -1 }])

    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toMatchObject({ allowedMate: true, severity: 'blunder' })
    expect(flagged[0].winChanceLoss).toBeLessThan(0.05)
  })

  it('does not flag allowed mate when the mate was already forced', () => {
    const moves = movesFromSan('f3 e5 g4')
    expect(findMistakes(moves, [{ cp: 20 }, { cp: -60 }, { mate: -2 }, { mate: -1 }])).toEqual([])
  })

  it('sets both flags when a forced mate turns into being mated', () => {
    const moves = moveFrom('6k1/5ppp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1', 'Qd2')
    const flagged = findMistakes(moves, [{ mate: 1 }, { mate: -2 }])

    expect(flagged[0]).toMatchObject({ missedMate: true, allowedMate: true, severity: 'blunder', winChanceLoss: 1 })
  })

  it('flags stalemating the opponent instead of mating', () => {
    // Qf7 leaves Black, to move, with no legal move and not in check. Qg7# was mate.
    const moves = moveFrom('7k/8/5KQ1/8/8/8/8/8 w - - 0 1', 'Qf7')
    expect(new Chess(moves[0].fenAfter).isStalemate()).toBe(true)

    const flagged = findMistakes(moves, [{ mate: 1, best: 'g6g7' }, {}])

    expect(flagged[0]).toMatchObject({ missedMate: true, severity: 'blunder', winChanceLoss: 0.5 })
  })
})

describe('findMistakes: one colour only', () => {
  // White hangs the queen on ply 4, Black fails to take it and hangs their own on ply 7.
  const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5 d6 Qxd8+ Kxd8')
  const evals = cps(20, 25, 30, -40, -25, -880, 50, 900, 20)

  it('flags both sides by default', () => {
    expect(findMistakes(moves, evals).map((move) => [move.ply, move.color])).toEqual([
      [4, 'w'],
      [5, 'b'],
    ])
  })

  it('leaves out the opponent when restricted to White', () => {
    expect(findMistakes(moves, evals, { color: 'w' }).map((move) => move.san)).toEqual(['Qg5'])
  })

  it('leaves out the opponent when restricted to Black', () => {
    expect(findMistakes(moves, evals, { color: 'b' }).map((move) => move.san)).toEqual(['d6'])
  })
})

describe('findMistakes: input checks', () => {
  it('throws when there is not exactly one evaluation per position', () => {
    const moves = movesFromSan('e4 e5')
    expect(() => findMistakes(moves, cps(20, 25))).toThrow('Expected 3 evaluations for 2 moves')
    expect(() => findMistakes(moves, cps(20, 25, 30, 35))).toThrow('got 4')
    expect(() => findMistakes([], [])).toThrow('Expected 1 evaluations')
  })

  it('returns nothing for a game without moves', () => {
    expect(findMistakes([], cps(15))).toEqual([])
  })

  it('reports the ply of the move, not its place in the list', () => {
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Qg5').slice(4)
    expect(findMistakes(moves, cps(-25, -880))[0].ply).toBe(4)
  })
})
