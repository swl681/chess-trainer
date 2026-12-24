/** Moves in UCI notation, read against a position. */
import type { Chess, Move, PieceSymbol, Square } from 'chess.js'
import { tryMove } from '../classify/board'
import type { Uci } from './types'

const UCI_PATTERN = /^[a-h][1-8][a-h][1-8][qrbn]?$/

/** The UCI notation of a chess.js move. */
export function uciOf(move: Move): Uci {
  return move.from + move.to + (move.promotion ?? '')
}

/**
 * Finds the legal move a UCI string stands for, without changing the
 * position. Returns undefined when the string is not a legal move. A pawn
 * move to the last rank needs its promotion piece.
 */
export function legalMove(chess: Chess, uci: string | undefined): Move | undefined {
  if (!uci || !UCI_PATTERN.test(uci)) return undefined
  const move = tryMove(chess, {
    from: uci.slice(0, 2) as Square,
    to: uci.slice(2, 4) as Square,
    promotion: (uci[4] as PieceSymbol | undefined) ?? undefined,
  })
  if (!move) return undefined
  chess.undo()
  // chess.js ignores a promotion piece on a move that does not promote.
  return uciOf(move) === uci ? move : undefined
}

/**
 * Like `legalMove`, but also accepts castling written as "king takes own
 * rook" (e1h1), which some engines and boards use. The move returned is the
 * normal king move (e1g1).
 */
export function engineMove(chess: Chess, uci: string | undefined): Move | undefined {
  const direct = legalMove(chess, uci)
  if (direct || !uci || !UCI_PATTERN.test(uci)) return direct
  const from = uci.slice(0, 2) as Square
  if (chess.get(from)?.type !== 'k' || from[0] !== 'e' || uci.length !== 4 || uci[3] !== from[1]) return undefined
  if (uci[2] === 'h') return legalMove(chess, `${from}g${from[1]}`)
  if (uci[2] === 'a') return legalMove(chess, `${from}c${from[1]}`)
  return undefined
}
