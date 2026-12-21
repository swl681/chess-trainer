import { Chess } from 'chess.js'

/** One position reached in a game, with the move that was played from it. */
export interface PlayedMove {
  /** Half-move index, starting at 0 for White's first move. */
  ply: number
  /** FEN of the position before the move. */
  fenBefore: string
  /** FEN of the position after the move. */
  fenAfter: string
  /** The move in standard algebraic notation, for example "Nf3". */
  san: string
  /** The move in UCI notation, for example "g1f3". */
  uci: string
  color: 'w' | 'b'
}

/** Replays a PGN and returns every position with the move played from it. */
export function movesFromPgn(pgn: string): PlayedMove[] {
  const game = new Chess()
  game.loadPgn(pgn)
  return game.history({ verbose: true }).map((move, ply) => ({
    ply,
    fenBefore: move.before,
    fenAfter: move.after,
    san: move.san,
    uci: move.from + move.to + (move.promotion ?? ''),
    color: move.color,
  }))
}
