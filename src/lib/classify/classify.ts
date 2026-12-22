import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js'
import type { FlaggedMove, MistakeLabel } from '../analysis/types'
import { type CaptureThreat, afterPass, matesInOne, seeMove, tryMove, winningCaptures } from './board'
import { createsDiscoveredAttack, createsFork, createsPin, createsSkewer } from './tactics'

/**
 * Smallest material swing, in pawns, that counts as winning or losing
 * material. 2 leaves out a single pawn: winning a piece for nothing, a piece
 * for a pawn, or a rook for a minor piece all count, a loose pawn does not.
 */
export const MIN_MATERIAL = 2

/**
 * Finds the legal move a UCI string stands for, without changing the
 * position. Also accepts castling written as "king takes own rook" (e1h1).
 * Returns undefined when the string is not a legal move.
 */
function resolveUci(chess: Chess, uci: string | undefined): Move | undefined {
  if (!uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return undefined
  const from = uci.slice(0, 2) as Square
  const promotion = (uci[4] as PieceSymbol | undefined) ?? undefined
  const targets = [uci.slice(2, 4)]
  if (chess.get(from)?.type === 'k' && from[0] === 'e') {
    if (targets[0][0] === 'h') targets.push(`g${from[1]}`)
    if (targets[0][0] === 'a') targets.push(`c${from[1]}`)
  }
  for (const to of targets) {
    const move = tryMove(chess, { from, to: to as Square, promotion })
    if (move) {
      chess.undo()
      return move
    }
  }
  return undefined
}

/** The opponent's winning captures of pieces (not pawns) worth at least `MIN_MATERIAL`. */
function pieceThreats(chess: Chess): CaptureThreat[] {
  return winningCaptures(chess).filter((threat) => threat.piece !== 'p' && threat.gain >= MIN_MATERIAL)
}

/** The position after a move, on a fresh board. */
function positionAfter(fenBefore: string, move: Move): Chess {
  const chess = new Chess(fenBefore)
  chess.move(move)
  return chess
}

/**
 * Works out what kind of mistake a flagged move was. Returns every label
 * that applies, in the order of the list below, or an empty list when no rule
 * matches. Only `fenBefore`, `uci`, `bestMove`, `missedMate` and
 * `allowedMate` are read; the position after the move is derived by playing
 * `uci` from `fenBefore`.
 *
 * Words used in the rules: the "mover" made the flagged move, the "opponent"
 * is the other side. "SEE" is the static exchange evaluation in `board.ts`.
 * A capture "wins material" when its SEE is at least `MIN_MATERIAL` pawns.
 * "If the mover had passed" means the position before the move with the
 * opponent to move; it does not exist when the mover is in check.
 *
 * - `allowed-mate`: `flagged.allowedMate` is set.
 * - `missed-mate`: `flagged.missedMate` is set.
 * - `hung-piece`: the move made a piece (not a pawn) losable. Either
 *   (a) the moved piece itself: SEE of the played move is `-MIN_MATERIAL` or
 *   worse, counting anything the move captured, or
 *   (b) another piece of the mover: after the move the opponent has a capture
 *   of it that wins material, and had none on that square if the mover had
 *   passed. This covers moving away a defender, opening a line onto a piece,
 *   and the rook in castling. Part (b) is skipped when the mover was in check.
 * - `missed-capture`: the best move is a capture that wins material by SEE,
 *   and the played move is not a capture that wins at least as much by SEE.
 * - `missed-threat`: the opponent's threat was there before the move and was
 *   left alone, while the best move answers it. Needs `bestMove`, and the
 *   mover must not have been in check. Either
 *   (a) if the mover had passed, the opponent could win a piece (not a pawn)
 *   by a capture on some square; after the played move that same piece is
 *   still on that square and can still be won there; and after the best move
 *   it either has left the square or cannot be won there, or
 *   (b) if the mover had passed, the opponent had a mate in one; after the
 *   played move the opponent has a mate in one; after the best move there is
 *   none.
 *   A piece that moves away from a threat onto another losable square is
 *   `hung-piece` (a), not `missed-threat`, so for any one piece the two
 *   labels never both apply.
 * - `missed-fork`, `missed-pin`, `missed-skewer`, `missed-discovered-attack`:
 *   the best move would have created that tactic, as defined in `tactics.ts`.
 *
 * Labels that need the best move are left out when `bestMove` is missing, is
 * not legal in `fenBefore`, or equals the played move. When `uci` is not
 * legal in `fenBefore` only the two mate labels are decided.
 */
export function classifyMistake(flagged: FlaggedMove): MistakeLabel[] {
  const labels: MistakeLabel[] = []
  if (flagged.allowedMate) labels.push('allowed-mate')
  if (flagged.missedMate) labels.push('missed-mate')

  const before = new Chess(flagged.fenBefore)
  const played = resolveUci(before, flagged.uci)
  if (!played) return labels
  const resolvedBest = resolveUci(before, flagged.bestMove)
  const best = resolvedBest && resolvedBest.lan !== played.lan ? resolvedBest : undefined

  const after = positionAfter(flagged.fenBefore, played)
  const afterBest = best && positionAfter(flagged.fenBefore, best)
  const passed = afterPass(flagged.fenBefore)
  const threatsBefore = passed && pieceThreats(passed)
  const threatsAfter = pieceThreats(after)
  const playedSee = seeMove(before, played)

  const movedPieceHung = played.piece !== 'p' && playedSee <= -MIN_MATERIAL
  const otherPieceHung =
    threatsBefore !== undefined &&
    threatsAfter.some(
      (threat) =>
        threat.square !== played.to && !threatsBefore.some((old) => old.square === threat.square),
    )
  if (movedPieceHung || otherPieceHung) labels.push('hung-piece')

  if (best?.captured) {
    const bestSee = seeMove(before, best)
    const playedWinsAsMuch = played.captured !== undefined && playedSee >= bestSee
    if (bestSee >= MIN_MATERIAL && !playedWinsAsMuch) labels.push('missed-capture')
  }

  if (best && afterBest && passed && threatsBefore) {
    const threatsAfterBest = pieceThreats(afterBest)
    const ignoredCapture = threatsBefore.some(({ square, piece }) => {
      const stillThere = (chess: Chess) => {
        const occupant = chess.get(square)
        return occupant?.type === piece && occupant.color === played.color
      }
      const losable = (threats: CaptureThreat[]) => threats.some((threat) => threat.square === square)
      if (played.from === square || !stillThere(after) || !losable(threatsAfter)) return false
      return best.from === square || !stillThere(afterBest) || !losable(threatsAfterBest)
    })
    const ignoredMate =
      matesInOne(passed).length > 0 && matesInOne(after).length > 0 && matesInOne(afterBest).length === 0
    if (ignoredCapture || ignoredMate) labels.push('missed-threat')
  }

  if (best) {
    if (createsFork(flagged.fenBefore, best)) labels.push('missed-fork')
    if (createsPin(flagged.fenBefore, best)) labels.push('missed-pin')
    if (createsSkewer(flagged.fenBefore, best)) labels.push('missed-skewer')
    if (createsDiscoveredAttack(flagged.fenBefore, best)) labels.push('missed-discovered-attack')
  }
  return labels
}
