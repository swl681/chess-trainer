/**
 * The rules behind the board: legal destinations, UCI conversion and the
 * text shown to screen readers. Pure functions on top of chess.js, with no
 * DOM, so they can be tested on their own.
 */
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js'
import type { BoardColor, Uci } from '../../lib/training/types'

/** A piece a pawn may promote to, as the letter used in UCI. */
export type PromotionPiece = 'q' | 'r' | 'b' | 'n'

/** The promotion choices, in the order the picker shows them. */
export const PROMOTION_PIECES: readonly PromotionPiece[] = ['q', 'r', 'b', 'n']

const PIECE_NAMES: Record<PieceSymbol, string> = {
  k: 'king',
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
  p: 'pawn',
}

const UCI_PATTERN = /^([a-h][1-8])([a-h][1-8])([qrbn]?)$/

/** The English name of a piece letter, for example "queen" for "q". */
export function pieceName(piece: PieceSymbol): string {
  return PIECE_NAMES[piece]
}

function colorName(color: Color): BoardColor {
  return color === 'w' ? 'white' : 'black'
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Reads a FEN. Returns null when chess.js does not accept it. */
function load(fen: string): Chess | null {
  try {
    return new Chess(fen)
  } catch {
    return null
  }
}

/** Splits a UCI move into its squares and promotion piece. Null when it is not UCI. */
export function parseUci(uci: string): { from: Square; to: Square; promotion?: PromotionPiece } | null {
  const match = UCI_PATTERN.exec(uci)
  if (!match) return null
  const [, from, to, promotion] = match
  return {
    from: from as Square,
    to: to as Square,
    ...(promotion ? { promotion: promotion as PromotionPiece } : {}),
  }
}

/** Builds a UCI move, for example ("e7", "e8", "q") gives "e7e8q". */
export function toUci(from: string, to: string, promotion?: PromotionPiece): Uci {
  return `${from}${to}${promotion ?? ''}`
}

/** The side to move in a FEN. White when the FEN cannot be read. */
export function sideToMove(fen: string): BoardColor {
  return fen.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white'
}

/** Whether the side to move is in check. */
export function inCheck(fen: string): boolean {
  return load(fen)?.inCheck() ?? false
}

/**
 * Every legal move of the side to move, as a map from a square to the squares
 * its piece may go to. Castling is the king's two-square move ("e1" to "g1").
 * Empty when the game is over or the FEN cannot be read.
 */
export function legalDests(fen: string): Map<Square, Square[]> {
  const dests = new Map<Square, Square[]>()
  const chess = load(fen)
  if (!chess) return dests
  for (const move of chess.moves({ verbose: true })) {
    const targets = dests.get(move.from)
    if (!targets) dests.set(move.from, [move.to])
    else if (!targets.includes(move.to)) targets.push(move.to)
  }
  return dests
}

/** Whether moving from `from` to `to` is a legal pawn move to the last rank. */
export function isPromotion(fen: string, from: string, to: string): boolean {
  const chess = load(fen)
  if (!chess) return false
  return chess.moves({ verbose: true }).some((move) => move.from === from && move.to === to && move.promotion)
}

/** Plays a UCI move. Null when the move is not legal in the position. */
function play(fen: string, uci: Uci): { chess: Chess; san: string } | null {
  const chess = load(fen)
  const parsed = parseUci(uci)
  if (!chess || !parsed) return null
  try {
    const move = chess.move(parsed)
    // chess.js lets a promotion letter pass on a move that does not promote.
    if (move.promotion !== parsed.promotion) return null
    return { chess, san: move.san }
  } catch {
    return null
  }
}

/** The FEN after a legal UCI move, or null when the move is not legal. */
export function fenAfter(fen: string, uci: Uci): string | null {
  return play(fen, uci)?.chess.fen() ?? null
}

/** A legal UCI move in SAN, for example "Nf3". Null when the move is not legal. */
export function uciToSan(fen: string, uci: Uci): string | null {
  return play(fen, uci)?.san ?? null
}

/**
 * The position while the promotion picker is open: the pawn stands on its
 * target square, any captured piece is gone, and nothing else has changed.
 */
export function promotionPreviewFen(fen: string, from: string, to: string): string {
  const chess = load(fen)
  if (!chess) return fen
  const pawn = chess.remove(from as Square)
  if (!pawn) return fen
  chess.remove(to as Square)
  chess.put(pawn, to as Square)
  // Only the piece placement matters to the board, the other fields stay as they were.
  return [chess.fen().split(' ')[0], ...fen.trim().split(/\s+/).slice(1)].join(' ')
}

/** What came of reading a typed move. */
export type TypedMove = { ok: true; uci: Uci } | { ok: false; error: string }

/** Four square characters in a row: the text is meant as UCI, whatever follows. */
const UCI_SHAPE = /^[a-h][1-8][a-h][1-8]/i

/**
 * Tidies SAN typed in a hurry or on a phone keyboard: "nf3", "NF3", "o-o",
 * "0-0-0", "a8q" and "a8=q" become "Nf3", "Nf3", "O-O", "O-O-O", "a8=Q" and
 * "a8=Q". A leading lower-case "b" stays a pawn on the b-file ("bxc3"), and
 * only an upper-case "B" is a bishop.
 */
export function normaliseSan(typed: string): string {
  const castle = /^[o0]-[o0](-[o0])?([+#]?)$/i.exec(typed)
  if (castle) return `${castle[1] ? 'O-O-O' : 'O-O'}${castle[2]}`
  const first = typed.charAt(0)
  const isPiece = 'NRQKnrqk'.includes(first) || first === 'B'
  const san = isPiece ? first.toUpperCase() + typed.slice(1).toLowerCase() : typed.toLowerCase()
  // A piece letter after a square on the last rank is the promotion piece.
  return san.replace(/([a-h][18])=?([qrbn])([+#]?)$/, (_, square, piece, mark) => `${square}=${piece.toUpperCase()}${mark}`)
}

/**
 * Reads a move typed by the user, in SAN ("Nf3", "exd5", "O-O", "e8=Q") or in
 * UCI ("g1f3", "e7e8q"), and checks it against the position. SAN is first
 * taken as typed and then tidied with {@link normaliseSan}.
 */
export function parseTypedMove(fen: string, text: string): TypedMove {
  const typed = text.trim()
  if (!typed) return { ok: false, error: 'Type a move, for example Nf3 or g1f3.' }
  if (!load(fen)) return { ok: false, error: 'This position cannot be played.' }
  const illegal: TypedMove = { ok: false, error: `${typed} is not a legal move here.` }

  if (UCI_SHAPE.test(typed)) {
    // Text of this shape can only be UCI, so anything left over is a mistake.
    const uci = parseUci(typed.toLowerCase())
    if (!uci) return illegal
    if (!uci.promotion && isPromotion(fen, uci.from, uci.to)) {
      return { ok: false, error: `Add the piece to promote to, for example ${uci.from}${uci.to}q.` }
    }
    return fenAfter(fen, typed.toLowerCase()) ? { ok: true, uci: typed.toLowerCase() } : illegal
  }

  const tidy = normaliseSan(typed)
  for (const san of new Set([typed, tidy])) {
    const chess = new Chess(fen)
    try {
      // Strict, so that chess.js does no guessing of its own.
      const move = chess.move(san, { strict: true })
      return { ok: true, uci: toUci(move.from, move.to, move.promotion as PromotionPiece | undefined) }
    } catch {
      // Try the next spelling.
    }
  }

  // "e8" or "exf8" for a pawn that promotes there: say what is missing.
  const bare = tidy.replace(/[+#]$/, '')
  const promotes = new Chess(fen).moves({ verbose: true }).some((move) => move.promotion && move.san.replace(/=.*$/, '') === bare)
  if (promotes) return { ok: false, error: `Add the piece to promote to, for example ${bare}=Q.` }
  return illegal
}

/**
 * The last move in words when its SAN is not known: the position before it is
 * gone, so this names the piece now on the target square.
 */
function describeMoveInWords(chess: Chess, uci: Uci): string | null {
  const parsed = parseUci(uci)
  if (!parsed) return null
  const piece = chess.get(parsed.to)
  const name = piece ? `${pieceName(piece.type)} ` : ''
  return `${name}${parsed.from} to ${parsed.to}`
}

/**
 * The key facts of a position in a sentence or two, for screen readers: the
 * last move, check or the end of the game, and the side to move.
 *
 * `lastMoveSan` is used as given. Without it, `lastMove` (UCI) is described in
 * words, for example "knight g1 to f3".
 */
export function describePosition(fen: string, lastMove?: Uci, lastMoveSan?: string): string {
  const chess = load(fen)
  if (!chess) return 'The position cannot be shown.'
  const mover = capitalise(colorName(chess.turn()))
  const parts: string[] = []

  const last = lastMoveSan ?? (lastMove ? describeMoveInWords(chess, lastMove) : null)
  if (last) parts.push(`Last move: ${last}.`)

  if (chess.isCheckmate()) parts.push(`Checkmate. ${mover} has lost.`)
  else if (chess.isStalemate()) parts.push(`Stalemate. ${mover} has no legal move.`)
  else if (chess.isDraw()) parts.push('The game is drawn.')
  else if (chess.inCheck()) parts.push(`${mover} is in check and to move.`)
  else parts.push(`${mover} to move.`)
  return parts.join(' ')
}

/**
 * Where every piece stands, for screen readers, for example
 * "White: king e1, pawns e4 and f2. Black: king e8."
 */
export function describePieces(fen: string): string {
  const chess = load(fen)
  if (!chess) return ''
  const order: PieceSymbol[] = ['k', 'q', 'r', 'b', 'n', 'p']
  const sides = (['w', 'b'] as const).map((color) => {
    const groups = order.flatMap((type) => {
      const squares = chess.findPiece({ color, type }).toSorted()
      if (squares.length === 0) return []
      const list = squares.length === 1 ? squares[0] : `${squares.slice(0, -1).join(', ')} and ${squares.at(-1)}`
      return [`${pieceName(type)}${squares.length === 1 ? '' : 's'} ${list}`]
    })
    return `${capitalise(colorName(color))}: ${groups.join(', ')}.`
  })
  return sides.join(' ')
}

/**
 * The arrows on the board in words, for screen readers, for example
 * "Arrow: e2 to e4, best move." An arrow without a label of its own is
 * called good or bad by its tone.
 */
export function describeArrows(arrows: readonly { uci: Uci; tone: 'good' | 'bad' | 'neutral'; label?: string }[]): string {
  return arrows
    .flatMap(({ uci, tone, label }) => {
      const parsed = parseUci(uci)
      if (!parsed) return []
      const meaning = label ?? (tone === 'neutral' ? '' : `${tone} move`)
      return [`Arrow: ${parsed.from} to ${parsed.to}${meaning ? `, ${meaning}` : ''}.`]
    })
    .join(' ')
}
