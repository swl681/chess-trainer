import { Chess } from 'chess.js'

/**
 * Throws when a FEN is not a position the engine can search. Stockfish does
 * not check its input and crashes on an illegal position, so every FEN is
 * checked here first.
 *
 * Rejected are malformed FENs, positions without exactly one king per side,
 * and positions where the side that just moved is in check (the side to move
 * could capture the king).
 */
export function assertSearchablePosition(fen: string): void {
  let game: Chess
  try {
    game = new Chess(fen)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(detail.startsWith('Invalid FEN') ? detail : `Invalid FEN: ${detail}`, {
      cause: error,
    })
  }
  const mover = game.turn()
  const waiting = mover === 'w' ? 'b' : 'w'
  const [king] = game.findPiece({ type: 'k', color: waiting })
  if (king === undefined || game.isAttacked(king, mover)) {
    throw new Error(`Illegal position: the side not to move is in check (${fen.trim()})`)
  }
}
