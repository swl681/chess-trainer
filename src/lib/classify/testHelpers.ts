import { Chess, type Move } from 'chess.js'
import type { FlaggedMove } from '../analysis/types'

/**
 * Loads a FEN for a test and throws unless it is a position that can occur:
 * chess.js must accept it and the side that is not to move must not be in
 * check.
 */
export function legalPosition(fen: string): Chess {
  const chess = new Chess(fen)
  const waiting = chess.turn() === 'w' ? 'b' : 'w'
  const [king] = chess.findPiece({ type: 'k', color: waiting })
  if (chess.attackers(king, chess.turn()).length > 0) {
    throw new Error(`Illegal test position, the side not to move is in check: ${fen}`)
  }
  return chess
}

/** Plays a move given in SAN ("Nf3") or UCI ("g1f3"). Throws when it is not legal. */
export function play(chess: Chess, move: string): Move {
  const uci = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(move)
  if (uci) return chess.move({ from: uci[1], to: uci[2], promotion: uci[3] })
  return chess.move(move, { strict: true })
}

/**
 * Builds a `FlaggedMove` for a test from a real position: the move played and
 * the best move are given in SAN or UCI and must be legal, otherwise this
 * throws. The evaluations are placeholders, because classification does not
 * read them.
 */
export function flag(
  fen: string,
  played: string,
  best?: string,
  overrides: Partial<FlaggedMove> = {},
): FlaggedMove {
  const chess = legalPosition(fen)
  let bestMove: string | undefined
  if (best) {
    bestMove = play(chess, best).lan
    chess.undo()
  }
  const move = play(chess, played)
  const moveNumber = Number(fen.split(' ')[5])
  return {
    ply: (moveNumber - 1) * 2 + (move.color === 'w' ? 0 : 1),
    color: move.color,
    san: move.san,
    uci: move.lan,
    fenBefore: move.before,
    fenAfter: move.after,
    evalBefore: { cp: 0 },
    evalAfter: { cp: move.color === 'w' ? -300 : 300 },
    bestMove,
    winChanceLoss: 0.3,
    severity: 'blunder',
    missedMate: false,
    allowedMate: false,
    ...overrides,
  }
}
