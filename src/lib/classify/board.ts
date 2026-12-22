import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js'

/**
 * Board helpers on top of chess.js for mistake classification: piece values,
 * attackers and defenders, and a static exchange evaluation (SEE).
 *
 * Material is counted in pawns: P1 N3 B3 R5 Q9. The king has no material
 * value because it is never captured.
 */
export const PIECE_VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }

/**
 * Value used to order and compare pieces as attackers or targets. Same as
 * `PIECE_VALUE` except that the king is worth more than everything else.
 */
export const RANK_VALUE: Record<PieceSymbol, number> = { ...PIECE_VALUE, k: 100 }

/** A move given by its squares, as in UCI notation. */
export interface MoveSquares {
  from: Square
  to: Square
  promotion?: PieceSymbol
}

/** A capture that wins material for the side to move. */
export interface CaptureThreat {
  /** Square of the piece that would be captured. */
  square: Square
  /** Type of the piece that would be captured. */
  piece: PieceSymbol
  /** Material the capturing side wins once the exchange is over, in pawns. */
  gain: number
  /** The capturing move. */
  move: Move
}

const FILES = 'abcdefgh'

/** The eight directions as [file step, rank step], straight ones first. */
export const STRAIGHT: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]
export const DIAGONAL: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
]

/** The other colour. */
export function opposite(color: Color): Color {
  return color === 'w' ? 'b' : 'w'
}

/** File and rank of a square as numbers from 0 to 7. */
export function coords(square: Square): [number, number] {
  return [FILES.indexOf(square[0]), Number(square[1]) - 1]
}

/** The square at a file and rank from 0 to 7, or undefined when off the board. */
export function squareAt(file: number, rank: number): Square | undefined {
  if (file < 0 || file > 7 || rank < 0 || rank > 7) return undefined
  return `${FILES[file]}${rank + 1}` as Square
}

/** The directions a sliding piece moves in. Empty for pieces that do not slide. */
export function slideDirections(piece: PieceSymbol): ReadonlyArray<readonly [number, number]> {
  if (piece === 'r') return STRAIGHT
  if (piece === 'b') return DIAGONAL
  if (piece === 'q') return [...STRAIGHT, ...DIAGONAL]
  return []
}

/**
 * Walks from a square in one direction and returns the occupied squares it
 * meets, nearest first, up to `limit` of them.
 */
export function piecesOnRay(
  chess: Chess,
  from: Square,
  direction: readonly [number, number],
  limit = 2,
): Square[] {
  const found: Square[] = []
  let [file, rank] = coords(from)
  while (found.length < limit) {
    file += direction[0]
    rank += direction[1]
    const square = squareAt(file, rank)
    if (!square) break
    if (chess.get(square)) found.push(square)
  }
  return found
}

/**
 * The line an absolutely pinned piece is pinned along, as a direction from
 * its king towards the piece, or undefined when the piece is not pinned to
 * its king.
 */
export function pinLine(chess: Chess, square: Square): readonly [number, number] | undefined {
  const piece = chess.get(square)
  if (!piece || piece.type === 'k') return undefined
  const kingSquare = chess.findPiece({ type: 'k', color: piece.color })[0]
  if (!kingSquare) return undefined
  const [kingFile, kingRank] = coords(kingSquare)
  const [file, rank] = coords(square)
  const df = file - kingFile
  const dr = rank - kingRank
  if (df !== 0 && dr !== 0 && Math.abs(df) !== Math.abs(dr)) return undefined
  const direction = [Math.sign(df), Math.sign(dr)] as const
  const [first, second] = piecesOnRay(chess, kingSquare, direction, 2)
  if (first !== square || !second) return undefined
  const pinner = chess.get(second)
  if (!pinner || pinner.color === piece.color) return undefined
  const straight = direction[0] === 0 || direction[1] === 0
  const pins = pinner.type === 'q' || pinner.type === (straight ? 'r' : 'b')
  return pins ? direction : undefined
}

/** Squares of the pieces of one colour that attack a square. Pins are ignored. */
export function attackers(chess: Chess, square: Square, by: Color): Square[] {
  return chess.attackers(square, by)
}

/**
 * Squares of the pieces that defend the piece on a square: pieces of its own
 * colour that attack the square, leaving out any that are absolutely pinned.
 * A pinned piece can only move along the line of its pin, and a square
 * holding a piece of its own colour is never on that line, so it could not
 * legally recapture.
 *
 * Simplifications: the king always counts as a defender, even when
 * recapturing would walk into check, and defenders standing behind another
 * piece on the same line (x-ray) do not count. Use the exchange evaluation
 * when those cases matter.
 */
export function defenders(chess: Chess, square: Square): Square[] {
  const piece = chess.get(square)
  if (!piece) return []
  return chess.attackers(square, piece.color).filter((from) => !pinLine(chess, from))
}

/** Plays a move given by its squares. Returns undefined when it is not legal. */
export function tryMove(chess: Chess, move: MoveSquares): Move | undefined {
  try {
    return chess.move(move)
  } catch {
    return undefined
  }
}

/**
 * Static exchange evaluation of a square for the side to move: the material
 * it wins, in pawns, by capturing the enemy piece on the square and
 * continuing the exchange there. Either side may stop capturing when going on
 * would lose material, so the result is never negative. 0 when there is
 * nothing to capture or capturing does not pay.
 *
 * Each capture is made by the least valuable piece that can legally make it,
 * with the king last. Because only legal moves are played, a pinned piece
 * does not take part, a king does not capture a protected piece, pieces
 * lined up behind one another (batteries, x-rays) join in as the line opens,
 * and a side that is in check from elsewhere cannot recapture. A pawn that
 * captures onto the last rank promotes to a queen.
 *
 * Simplifications: only captures on the one square are considered, so
 * in-between moves, checks and threats elsewhere are not seen, and with two
 * attackers of equal value the one chess.js lists first is used.
 */
export function exchangeGain(chess: Chess, square: Square): number {
  const victim = chess.get(square)
  const turn = chess.turn()
  if (!victim || victim.color === turn) return 0
  const candidates = chess
    .attackers(square, turn)
    .map((from) => ({ from, rank: RANK_VALUE[chess.get(from)?.type ?? 'k'] }))
    .sort((a, b) => a.rank - b.rank)
  for (const { from } of candidates) {
    const made = tryMove(chess, { from, to: square, promotion: 'q' })
    if (!made) continue
    const promoted = made.promotion ? PIECE_VALUE[made.promotion] - PIECE_VALUE.p : 0
    const gain = PIECE_VALUE[victim.type] + promoted - exchangeGain(chess, square)
    chess.undo()
    return Math.max(0, gain)
  }
  return 0
}

/**
 * Static exchange evaluation of a move: the material the mover wins (positive)
 * or loses (negative), in pawns, counting what the move captures, a
 * promotion, and the exchange on the destination square that follows when the
 * opponent starts capturing there. Unlike `exchangeGain` the first move is
 * forced, so the result can be negative. For a move that captures nothing it
 * is 0 when the piece is safe on its new square and negative when it can be
 * won there. Throws when the move is not legal. The position is left
 * unchanged.
 */
export function seeMove(chess: Chess, move: MoveSquares): number {
  const made = chess.move(move)
  let gain = made.captured ? PIECE_VALUE[made.captured] : 0
  if (made.promotion) gain += PIECE_VALUE[made.promotion] - PIECE_VALUE.p
  gain -= exchangeGain(chess, made.to)
  chess.undo()
  return gain
}

/**
 * Every capture by the side to move that wins material according to
 * `seeMove`, at most one per captured piece (the most profitable one).
 * Promotions are counted as queen promotions only.
 */
export function winningCaptures(chess: Chess): CaptureThreat[] {
  const best = new Map<Square, CaptureThreat>()
  for (const move of chess.moves({ verbose: true })) {
    if (!move.captured) continue
    if (move.promotion && move.promotion !== 'q') continue
    const gain = seeMove(chess, move)
    if (gain <= 0) continue
    // An en passant capture takes the pawn beside the capturing pawn.
    const square = move.isEnPassant() ? (`${move.to[0]}${move.from[1]}` as Square) : move.to
    const known = best.get(square)
    if (!known || gain > known.gain) best.set(square, { square, piece: move.captured, gain, move })
  }
  return [...best.values()]
}

/** The moves of the side to move that give checkmate at once. */
export function matesInOne(chess: Chess): Move[] {
  return chess.moves({ verbose: true }).filter((move) => move.san.endsWith('#'))
}

/**
 * The same position with the other side to move, as if the side to move had
 * passed. Used to ask what the opponent is already threatening. Returns
 * undefined when the side to move is in check, because passing is then not
 * possible and the resulting position would be illegal.
 */
export function afterPass(fen: string): Chess | undefined {
  const chess = new Chess(fen)
  if (chess.isCheck()) return undefined
  const fields = fen.trim().split(/\s+/)
  fields[1] = fields[1] === 'w' ? 'b' : 'w'
  fields[3] = '-'
  return new Chess(fields.join(' '))
}
