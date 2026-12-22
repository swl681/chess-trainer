import { Chess } from 'chess.js'
import type { GamePhase } from '../analysis/types'

/**
 * Plies at which Lichess says the middlegame and the endgame begin. A phase
 * that was never reached is absent, or null in raw JSON.
 */
export interface Division {
  middle?: number | null
  end?: number | null
}

/** With at most this many pieces (no kings, no pawns) on the board it is an endgame. */
export const ENDGAME_PIECES = 6
/** With at most this many pieces (no kings, no pawns) on the board the opening is over. */
export const MIDDLEGAME_PIECES = 10
/** A side with fewer pieces than this left on its home rank has finished developing. */
export const BACK_RANK_PIECES = 4
/** Without a position: the opening lasts until this ply. */
export const OPENING_PLIES = 20
/** Without a position: the endgame starts at this ply. */
export const ENDGAME_PLY = 60

/**
 * The phase of the game in which the move at `ply` (0 for White's first move)
 * was played.
 *
 * 1. With a Lichess `division`: endgame when `ply >= division.end`, otherwise
 *    middlegame when `ply >= division.middle`, otherwise opening. A missing
 *    or null value means that phase was never reached. This assumes Lichess counts
 *    plies the same way as `ply` here.
 * 2. Otherwise, with the FEN of the position the move was played from, a
 *    material rule modelled on the one Lichess uses. Count the knights,
 *    bishops, rooks and queens of both sides together:
 *    - endgame when there are at most 6,
 *    - otherwise middlegame when there are at most 10, or when either side
 *      has fewer than 4 of its pieces (king included, pawns not) on its home
 *      rank,
 *    - otherwise opening.
 *    Unlike Lichess, how far the two armies are mixed is not measured.
 * 3. With neither: opening before ply 20, endgame from ply 60, middlegame in
 *    between. This is a rough guess from typical game lengths.
 *
 * Throws when the FEN is used and is not one that chess.js accepts.
 */
export function gamePhase(ply: number, division?: Division, fen?: string): GamePhase {
  if (division) {
    if (division.end != null && ply >= division.end) return 'endgame'
    if (division.middle != null && ply >= division.middle) return 'middlegame'
    return 'opening'
  }
  if (fen) return phaseFromPosition(fen)
  if (ply >= ENDGAME_PLY) return 'endgame'
  return ply < OPENING_PLIES ? 'opening' : 'middlegame'
}

function phaseFromPosition(fen: string): GamePhase {
  const board = new Chess(fen).board()
  let pieces = 0
  const home = { w: 0, b: 0 }
  board.forEach((row, index) => {
    for (const cell of row) {
      if (!cell || cell.type === 'p') continue
      if (cell.type !== 'k') pieces += 1
      // board() lists rank 8 first, so index 0 is Black's home rank.
      if ((cell.color === 'b' && index === 0) || (cell.color === 'w' && index === 7)) home[cell.color] += 1
    }
  })
  if (pieces <= ENDGAME_PIECES) return 'endgame'
  if (pieces <= MIDDLEGAME_PIECES) return 'middlegame'
  if (home.w < BACK_RANK_PIECES || home.b < BACK_RANK_PIECES) return 'middlegame'
  return 'opening'
}
