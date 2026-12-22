/**
 * Test fixtures for the drill builders and judges: short real games with
 * hand-written evaluations. The mistakes are produced by the same code the
 * app uses (`findMistakes` and `classifyMistake`), so they have the shape of
 * stored mistakes.
 */
import { findMistakes } from '../analysis/findMistakes'
import type { PositionEval } from '../analysis/types'
import { classifyMistake } from '../classify'
import type { Color, StoredGame } from '../game'
import { movesFromSan } from '../position'
import type { LabelledMistake, StoredAnalysis } from '../store'

export interface DrillFixture {
  game: StoredGame
  analysis: StoredAnalysis
  /** Flagged moves of both sides, with labels. */
  mistakes: LabelledMistake[]
}

/**
 * Builds a fixture from moves in SAN. Every position is worth +20 for White
 * unless `evals` says otherwise for its index (the position before that ply).
 */
export function drillFixture(
  id: string,
  moves: string,
  userColor: Color | 'unknown',
  evals: Record<number, PositionEval>,
): DrillFixture {
  const played = movesFromSan(moves)
  const positionEvals = Array.from({ length: played.length + 1 }, (_, index) => evals[index] ?? { cp: 20 })
  return {
    game: {
      id,
      source: 'lichess',
      userColor: userColor === 'unknown' ? undefined : userColor,
      white: { name: 'White' },
      black: { name: 'Black' },
      result: '*',
      playedAt: 1_700_000_000_000,
      moves,
    },
    analysis: { gameId: id, source: 'engine', depth: 12, evals: positionEvals, analysedAt: 1_700_000_100_000 },
    mistakes: findMistakes(played, positionEvals).map((flagged) => ({ ...flagged, labels: classifyMistake(flagged) })),
  }
}

/**
 * A Scandinavian. Flagged: 3... Qa5 (ply 5, Black, mistake), 4. Bc4 (ply 6,
 * mistake, no best move known), 11. Bf4 (ply 20, blunder, hangs the bishop
 * to Qxf4; the best move is castling long, written as king takes rook) and
 * 13. a3 (ply 24, mistake, ignores the threat b5xc4; best Bb3).
 * Unflagged White moves of interest: 2. exd5 (ply 2, a capture onto a square
 * the queen attacks) and 10. g4 (ply 18, a pawn onto a square attacked
 * twice, where it cannot be won).
 */
export function scandinavian(userColor: Color | 'unknown' = 'white'): DrillFixture {
  return drillFixture(
    'scandi01',
    'e4 d5 exd5 Qxd5 Nc3 Qa5 Bc4 Nf6 d3 c6 Bd2 Qc7 Nf3 Bg4 h3 Bh5 Qe2 e6 g4 Bg6 Bf4 Qxf4 O-O b5 a3 bxc4 dxc4',
    userColor,
    {
      5: { cp: 20, best: 'd5d8' },
      6: { cp: 150 },
      20: { cp: 20, best: 'e1a1' },
      21: { cp: -350, best: 'c7f4' },
      22: { cp: -350 },
      23: { cp: -350 },
      24: { cp: -340, best: 'c4b3' },
      25: { cp: -650, best: 'b5c4' },
      26: { cp: -650 },
      27: { cp: -650 },
    },
  )
}

/**
 * A Scotch. Flagged: 10... Bf5 (ply 19, Black, blunder, hangs the bishop to
 * Nxf5; best Nxg3). Unflagged Black moves of interest: 3... exd4 (ply 5),
 * 7... g5 (ply 13, a pawn onto a square the bishop attacks) and 8... Nxe4
 * (ply 15, a knight takes a pawn that only a pinned knight guards).
 */
export function scotch(userColor: Color | 'unknown' = 'black'): DrillFixture {
  return drillFixture(
    'scotch01',
    'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nc3 Bb4 Bg5 h6 Bh4 g5 Bg3 Nxe4 Qd3 d5 O-O-O Bf5 Nxf5',
    userColor,
    {
      16: { cp: -80 },
      17: { cp: -80 },
      18: { cp: -80 },
      19: { cp: -80, best: 'e4g3' },
      20: { cp: 300, best: 'd4f5' },
      21: { cp: 300 },
    },
  )
}

/** Scholar's Mate. Flagged: 3... Nf6 (ply 5, Black, blunder, allows Qxf7#; best g6). */
export function scholars(userColor: Color | 'unknown' = 'black'): DrillFixture {
  return drillFixture('scholar1', 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#', userColor, {
    5: { cp: 10, best: 'g7g6' },
    6: { mate: 1, best: 'h5f7' },
    7: { mate: 0 },
  })
}

/**
 * Legal's Mate. Flagged: 4... g6 (ply 7, Black, blunder; best Nf6) and
 * 5... Bxd1 (ply 9, blunder, allows mate in two starting with Bxf7+; best
 * dxe5). Black is in check before 6... Ke7 (ply 11).
 */
export function legals(userColor: Color | 'unknown' = 'black'): DrillFixture {
  return drillFixture('legals01', 'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7 Nd5#', userColor, {
    7: { cp: 30, best: 'g8f6' },
    8: { cp: 250, best: 'f3e5' },
    9: { cp: 250, best: 'd6e5' },
    10: { mate: 2, best: 'c4f7' },
    11: { mate: 1, best: 'e8e7' },
    12: { mate: 1, best: 'c3d5' },
    13: { mate: 0 },
  })
}
