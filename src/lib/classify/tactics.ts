import { Chess, type Move, type Square } from 'chess.js'
import {
  RANK_VALUE,
  defenders,
  exchangeGain,
  opposite,
  piecesOnRay,
  seeMove,
  slideDirections,
  tryMove,
} from './board'

/**
 * Tactic detectors. Each one takes the position before a move and the move,
 * and says whether playing the move creates that tactic. They look one move
 * deep at the geometry of the position and do not calculate, so a detected
 * tactic is a pattern on the board, not a proof that it wins material.
 *
 * Shared definitions:
 * - "Value" is P1 N3 B3 R5 Q9, with the king above everything.
 * - A piece is "loose" when it is not a pawn and is either undefended (see
 *   `defenders`) or worth more than the piece attacking it.
 * - The move must not lose material: `seeMove` of the move is not negative.
 * - For a fork, pin or skewer the moved piece must also be "secure" on its
 *   new square: the opponent has no capture of it that pays (`exchangeGain`
 *   on the square is 0). A piece that is attacked but defended well enough is
 *   secure. A piece that captures and is simply recaptured in an even trade
 *   is not, because the tactic disappears with it. A discovered attack does
 *   not need this, since it is made by the piece left behind.
 * - A move that gives checkmate creates no tactic.
 */

/** A piece standing in front of another on a line from a sliding piece. */
interface Lineup {
  front: Square
  back: Square
}

/** Whether the enemy piece on a square is loose against an attacker of the given value. */
function isLoose(chess: Chess, square: Square, attackerValue: number): boolean {
  const piece = chess.get(square)
  if (!piece || piece.type === 'p' || piece.type === 'k') return false
  return RANK_VALUE[piece.type] > attackerValue || defenders(chess, square).length === 0
}

/**
 * Plays the move on a copy and returns the new position, or undefined when
 * the move is illegal, gives checkmate, loses material, or (with `secure`)
 * leaves the moved piece where the opponent can profitably capture it.
 */
function playSafely(fenBefore: string, move: Move, secure: boolean): Chess | undefined {
  const chess = new Chess(fenBefore)
  if (seeMove(chess, move) < 0) return undefined
  if (!tryMove(chess, move) || chess.isCheckmate()) return undefined
  if (secure && exchangeGain(chess, move.to) > 0) return undefined
  return chess
}

/** Pairs of enemy pieces lined up behind one another as seen from a sliding piece. */
function lineups(chess: Chess, square: Square): Lineup[] {
  const piece = chess.get(square)
  if (!piece) return []
  const found: Lineup[] = []
  for (const direction of slideDirections(piece.type)) {
    const [front, back] = piecesOnRay(chess, square, direction, 2)
    if (!front || !back) continue
    if (chess.get(front)?.color === piece.color || chess.get(back)?.color === piece.color) continue
    found.push({ front, back })
  }
  return found
}

/** Lineups the moved piece sees after the move that it did not see before it. */
function newLineups(fenBefore: string, after: Chess, move: Move): Lineup[] {
  const before = new Chess(fenBefore)
  const old = new Set(lineups(before, move.from).map((pair) => `${pair.front}${pair.back}`))
  return lineups(after, move.to).filter((pair) => !old.has(`${pair.front}${pair.back}`))
}

/**
 * Fork: after the move, the moved piece is secure and attacks two or more
 * enemy targets, where a target is the king or a loose piece. Pawns are never
 * targets. Attacks are direct attacks by the moved piece only.
 */
export function createsFork(fenBefore: string, move: Move): boolean {
  const after = playSafely(fenBefore, move, true)
  if (!after) return false
  const forker = after.get(move.to)
  if (!forker) return false
  const enemy = opposite(forker.color)
  let targets = 0
  for (const row of after.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== enemy) continue
      if (!after.attackers(cell.square, forker.color).includes(move.to)) continue
      if (cell.type === 'k' || isLoose(after, cell.square, RANK_VALUE[forker.type])) targets += 1
    }
  }
  return targets >= 2
}

/**
 * Pin: the moved piece is a bishop, rook or queen that is secure after the move
 * and newly has two enemy pieces lined up in front of it, where
 * - the front piece is neither a pawn nor the king,
 * - the back piece is the king, or is worth more than both the front piece
 *   and the pinning piece, and
 * - the front piece cannot capture the pinning piece, unless it is worth more
 *   than the pinning piece (it would then lose material by doing so, since
 *   the pinning piece is secure).
 * "Newly" means the piece did not already have the same two pieces lined up
 * from the square it came from.
 */
export function createsPin(fenBefore: string, move: Move): boolean {
  const after = playSafely(fenBefore, move, true)
  if (!after) return false
  const pinner = after.get(move.to)
  if (!pinner) return false
  return newLineups(fenBefore, after, move).some(({ front, back }) => {
    const frontPiece = after.get(front)
    const backPiece = after.get(back)
    if (!frontPiece || !backPiece) return false
    if (frontPiece.type === 'p' || frontPiece.type === 'k') return false
    const frontValue = RANK_VALUE[frontPiece.type]
    const backValue = RANK_VALUE[backPiece.type]
    const pinnerValue = RANK_VALUE[pinner.type]
    const valuable = backPiece.type === 'k' || (backValue > frontValue && backValue > pinnerValue)
    if (!valuable) return false
    const hitsBack = after.attackers(move.to, frontPiece.color).includes(front)
    return !hitsBack || frontValue > pinnerValue
  })
}

/**
 * Skewer: the moved piece is a bishop, rook or queen that is secure after the
 * move and newly has two enemy pieces lined up in front of it, where
 * - the front piece is the king (so the move gives check along that line) or
 *   is loose against the skewering piece, so it has to move or be lost,
 * - the back piece is worth less than the front piece, and
 * - the back piece is loose against the skewering piece.
 */
export function createsSkewer(fenBefore: string, move: Move): boolean {
  const after = playSafely(fenBefore, move, true)
  if (!after) return false
  const attacker = after.get(move.to)
  if (!attacker) return false
  const attackerValue = RANK_VALUE[attacker.type]
  return newLineups(fenBefore, after, move).some(({ front, back }) => {
    const frontPiece = after.get(front)
    const backPiece = after.get(back)
    if (!frontPiece || !backPiece) return false
    if (frontPiece.type !== 'k' && !isLoose(after, front, attackerValue)) return false
    if (RANK_VALUE[backPiece.type] >= RANK_VALUE[frontPiece.type]) return false
    return isLoose(after, back, attackerValue)
  })
}

/**
 * Discovered attack: the move takes a piece off a line, and a bishop, rook or
 * queen of the same colour standing behind it now attacks an enemy target
 * that the moved piece was blocking before. The target is the king
 * (discovered check) or a piece that is loose against the uncovered piece.
 * The move must not lose material, but the moved piece may be traded off.
 * Lines opened only by the pawn removed in an en passant capture are not
 * looked at. Castling can never match: the king leaves a line only along the
 * back rank, and there the castling rook lands between it and any piece
 * behind it.
 */
export function createsDiscoveredAttack(fenBefore: string, move: Move): boolean {
  const after = playSafely(fenBefore, move, false)
  if (!after) return false
  const before = new Chess(fenBefore)
  for (const row of before.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== move.color || cell.square === move.from) continue
      for (const direction of slideDirections(cell.type)) {
        // The moved piece must have been the first piece on this ray.
        if (piecesOnRay(before, cell.square, direction, 1)[0] !== move.from) continue
        const [hit] = piecesOnRay(after, cell.square, direction, 1)
        if (!hit) continue
        const target = after.get(hit)
        if (!target || target.color === move.color) continue
        if (target.type === 'k' || isLoose(after, hit, RANK_VALUE[cell.type])) return true
      }
    }
  }
  return false
}
