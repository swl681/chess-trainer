// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MoveEval, StoredGame } from '../game'
import { movesFromSan } from '../position'
import { findMistakes } from './findMistakes'
import { analysisFromLichess, positionEvalsFromLichess, START_POSITION_CP } from './lichessEvals'

function game(moves: string, evals?: MoveEval[]): StoredGame {
  const stored: StoredGame = {
    id: 'abcd1234',
    source: 'lichess',
    white: { name: 'white' },
    black: { name: 'black' },
    result: '*',
    playedAt: 0,
    moves,
  }
  if (evals) stored.evals = evals
  return stored
}

/** A game that ends by resignation after 2. Qh5 Nc6. */
const SHORT = 'e4 e5 Qh5 Nc6'

describe('positionEvalsFromLichess', () => {
  it('shifts evaluations so that each entry is the position before a move', () => {
    const evals = positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, { cp: 30 }, { cp: -45 }, { cp: -30 }])

    expect(evals).toEqual([{ cp: START_POSITION_CP }, { cp: 20 }, { cp: 30 }, { cp: -45 }, { cp: -30 }])
  })

  it('gives the start position a small edge for White', () => {
    expect(START_POSITION_CP).toBeGreaterThan(0)
    expect(START_POSITION_CP).toBeLessThanOrEqual(30)
  })

  it('moves the better move to the position it should have been played from', () => {
    // Lichess says 2. Qh5 (ply 2) should have been Nf3.
    const evals = positionEvalsFromLichess(movesFromSan(SHORT), [
      { cp: 20 },
      { cp: 30 },
      { cp: -45, best: 'g1f3' },
      { cp: -30 },
    ])

    expect(evals?.[2]).toEqual({ cp: 30, best: 'g1f3' })
    expect(evals?.[3]).toEqual({ cp: -45 })
    expect(evals?.filter((entry) => entry.best !== undefined)).toHaveLength(1)
  })

  it('keeps a better move for the very first move on the start position', () => {
    const evals = positionEvalsFromLichess(movesFromSan('g4 e5'), [{ cp: -110, best: 'e2e4' }, { cp: -100 }])
    expect(evals?.[0]).toEqual({ cp: START_POSITION_CP, best: 'e2e4' })
  })

  it('copies forced mates with their sign', () => {
    const evals = positionEvalsFromLichess(movesFromSan('f3 e5 g4 d5'), [
      { cp: -60 },
      { cp: -50 },
      { mate: -1, best: 'e2e4' },
      { cp: 300, best: 'd8h4' },
    ])

    expect(evals?.[3]).toEqual({ mate: -1, best: 'd8h4' })
    expect(evals?.[4]).toEqual({ cp: 300 })
  })

  it('ends a checkmated game with mate 0 when Lichess has no entry for the final position', () => {
    const moves = movesFromSan('f3 e5 g4 Qh4#')
    const evals = positionEvalsFromLichess(moves, [{ cp: -60 }, { cp: -50 }, { mate: -1, best: 'e2e4' }])

    expect(evals).toHaveLength(5)
    expect(evals?.[4]).toEqual({ mate: 0 })
  })

  it('ends a checkmated game with mate 0 whatever Lichess says about the final position', () => {
    const moves = movesFromSan('f3 e5 g4 Qh4#')
    for (const last of [{ mate: 0 }, { mate: -1 }, { cp: -9999 }, {}]) {
      const evals = positionEvalsFromLichess(moves, [{ cp: -60 }, { cp: -50 }, { mate: -1 }, last])
      expect(evals?.[4]).toEqual({ mate: 0 })
    }
  })

  it('ends a stalemated game with an evaluation that has no value', () => {
    // The shortest known stalemate, by Sam Loyd.
    const sans = 'e3 a5 Qh5 Ra6 Qxa5 h5 h4 Rah6 Qxc7 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6'
    const moves = movesFromSan(sans)
    const lichess: MoveEval[] = moves.slice(0, -1).map(() => ({ cp: 700 }))

    const evals = positionEvalsFromLichess(moves, lichess)

    expect(evals).toHaveLength(moves.length + 1)
    expect(evals?.at(-1)).toEqual({})
    expect(evals?.at(-2)).toEqual({ cp: 700 })
  })

  it('repeats the last known evaluation when an unfinished final position has no entry', () => {
    const evals = positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, { cp: 30 }, { cp: -45, best: 'g1f3' }])

    expect(evals).toHaveLength(5)
    expect(evals?.[4]).toEqual({ cp: -45 })
    // The repeated entry is a copy without the best move, which belongs to the earlier position.
    expect(evals?.[3]).toEqual({ cp: -45 })
    expect(evals?.[2].best).toBe('g1f3')
  })

  it('repeats the last known evaluation when the final entry is empty', () => {
    const evals = positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, { cp: 30 }, { mate: 4 }, {}])
    expect(evals?.[4]).toEqual({ mate: 4 })
  })

  it('returns null when more than the final position is missing', () => {
    expect(positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, { cp: 30 }])).toBeNull()
    expect(positionEvalsFromLichess(movesFromSan(SHORT), [])).toBeNull()
  })

  it('returns null when an entry in the middle has no value', () => {
    expect(positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, {}, { cp: -45 }, { cp: -30 }])).toBeNull()
    expect(
      positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, { best: 'e7e5' }, { cp: -45 }, { cp: -30 }]),
    ).toBeNull()
  })

  it('returns null when there are more evaluations than moves', () => {
    const lichess = [{ cp: 20 }, { cp: 30 }, { cp: -45 }, { cp: -30 }, { cp: -30 }]
    expect(positionEvalsFromLichess(movesFromSan(SHORT), lichess)).toBeNull()
  })

  it('returns null when a position that is not final claims to be checkmate', () => {
    expect(positionEvalsFromLichess(movesFromSan(SHORT), [{ cp: 20 }, { mate: 0 }, { cp: -45 }, { cp: -30 }])).toBeNull()
  })

  it('returns null for a game without moves', () => {
    expect(positionEvalsFromLichess([], [])).toBeNull()
  })

  it('does not change the Lichess entries it was given', () => {
    const lichess: MoveEval[] = [{ cp: 20 }, { cp: 30 }, { cp: -45, best: 'g1f3' }, { cp: -30 }]
    const copy = structuredClone(lichess)
    positionEvalsFromLichess(movesFromSan(SHORT), lichess)
    expect(lichess).toEqual(copy)
  })
})

describe('analysisFromLichess', () => {
  it('builds a stored analysis marked as coming from Lichess', () => {
    const analysis = analysisFromLichess(game(SHORT, [{ cp: 20 }, { cp: 30 }, { cp: -45 }, { cp: -30 }]), 1234)

    expect(analysis).toEqual({
      gameId: 'abcd1234',
      source: 'lichess',
      evals: [{ cp: START_POSITION_CP }, { cp: 20 }, { cp: 30 }, { cp: -45 }, { cp: -30 }],
      analysedAt: 1234,
    })
    expect(analysis).not.toHaveProperty('depth')
  })

  it('returns null for a game without Lichess analysis', () => {
    expect(analysisFromLichess(game(SHORT))).toBeNull()
    expect(analysisFromLichess(game(SHORT, []))).toBeNull()
  })

  it('returns null when the analysis stops early', () => {
    expect(analysisFromLichess(game(SHORT, [{ cp: 20 }]))).toBeNull()
  })

  it('throws when the stored moves are not legal', () => {
    expect(() => analysisFromLichess(game('e4 e5 Ke3', [{ cp: 20 }, { cp: 30 }, { cp: 0 }]))).toThrow('Illegal move')
  })
})

describe("Scholar's Mate from Lichess analysis to flagged moves", () => {
  const SCHOLARS = 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#'
  // After each move, from White's point of view. Lichess has no entry for the mated position.
  const lichess: MoveEval[] = [
    { cp: 25 },
    { cp: 30 },
    { cp: -35, best: 'g1f3' },
    { cp: -20 },
    { cp: -30 },
    { mate: 1, best: 'g7g6' },
  ]

  it('flags the early queen move as an inaccuracy and the move that allowed the mate as a blunder', () => {
    const analysis = analysisFromLichess(game(SCHOLARS, lichess), 1)
    expect(analysis?.evals).toHaveLength(8)

    const flagged = findMistakes(movesFromSan(SCHOLARS), analysis!.evals)

    expect(flagged).toHaveLength(2)
    // 2. Qh5 takes White from +30 to -35: about 6 points of winning chance.
    expect(flagged[0]).toMatchObject({
      ply: 2,
      color: 'w',
      san: 'Qh5',
      bestMove: 'g1f3',
      severity: 'inaccuracy',
      allowedMate: false,
      missedMate: false,
    })
    expect(flagged[0].winChanceLoss).toBeCloseTo(0.0598, 3)
    expect(flagged[1]).toMatchObject({
      ply: 5,
      color: 'b',
      san: 'Nf6',
      uci: 'g8f6',
      bestMove: 'g7g6',
      severity: 'blunder',
      allowedMate: true,
      missedMate: false,
      evalBefore: { cp: -30, best: 'g7g6' },
      evalAfter: { mate: 1 },
    })
    // Black was slightly better (about 53%) and is now getting mated.
    expect(flagged[1].winChanceLoss).toBeGreaterThan(0.5)
    expect(flagged[1].winChanceLoss).toBeLessThan(0.56)
  })

  it('does not flag the mating move, and keeps each side to its own moves', () => {
    const analysis = analysisFromLichess(game(SCHOLARS, lichess), 1)
    const moves = movesFromSan(SCHOLARS)

    expect(findMistakes(moves, analysis!.evals, { color: 'w' }).map((move) => move.san)).toEqual(['Qh5'])
    expect(findMistakes(moves, analysis!.evals, { color: 'b' }).map((move) => move.san)).toEqual(['Nf6'])
  })

  it('gives the same result when Lichess does include the final position', () => {
    const withFinal = analysisFromLichess(game(SCHOLARS, [...lichess, { mate: 0 }]), 1)
    const without = analysisFromLichess(game(SCHOLARS, lichess), 1)
    expect(withFinal).toEqual(without)
  })
})
