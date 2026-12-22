import { Chess } from 'chess.js'

/** Rook start files mapped to the file the king lands on when castling. */
const CASTLING_KING_FILE: Record<string, string> = { h: 'g', a: 'c' }

/**
 * A move with its move number, as written in a game score: "14. Qxd5" for
 * White and "14... Qxd5" for Black.
 *
 * @param ply Half-move index, starting at 0 for White's first move.
 */
export function numberedMove(ply: number, san: string): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '...'} ${san}`
}

/**
 * Converts a move in UCI notation to standard algebraic notation in the
 * given position. Castling written as "king takes rook" (for example `e1h1`),
 * which Lichess uses, is understood. Returns the UCI text unchanged when the
 * move is not legal in the position.
 */
export function sanFromUci(fen: string, uci: string): string {
  const from = uci.slice(0, 2)
  const to = uci.slice(2, 4)
  const promotion = uci.slice(4, 5) || undefined
  const attempts = [to]
  const kingFile = CASTLING_KING_FILE[to[0]]
  if (from[0] === 'e' && kingFile !== undefined) attempts.push(kingFile + to[1])
  for (const target of attempts) {
    try {
      return new Chess(fen).move({ from, to: target, promotion }).san
    } catch {
      // Not legal as written: try the next reading.
    }
  }
  return uci
}
