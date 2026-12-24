import { Chess } from 'chess.js'
import { matesInOne } from '../classify/board'
import type { PlayedMove } from '../position'
import type { FlaggedMove, PositionEval, Severity } from './types'
import { forcedMateFor, winChance } from './winChance'

export interface FindMistakesOptions {
  /** Only flag moves by this side, for example the app's user. Both sides when absent. */
  color?: 'w' | 'b'
  /** Smallest winning chance loss, from 0 to 1, that counts as an inaccuracy. Default 0.05. */
  inaccuracy?: number
  /** Smallest winning chance loss, from 0 to 1, that counts as a mistake. Default 0.10. */
  mistake?: number
  /** Smallest winning chance loss, from 0 to 1, that counts as a blunder. Default 0.15. */
  blunder?: number
  /**
   * A missed or allowed mate is a blunder unless the mover's winning chance
   * after the move is still at least this high. Then it is a mistake. This is
   * a winning chance from 0 to 1, not a loss. Default 0.75.
   */
  clearlyWinning?: number
}

/**
 * Default thresholds on the loss of winning chance, on the 0 to 1 scale of
 * `FlaggedMove.winChanceLoss`.
 *
 * These are the Lichess thresholds. Lichess states them as 0.1, 0.2 and 0.3
 * on a winning chance scale from -1 to +1, which is twice as wide, so the
 * same cut-offs are 0.05, 0.10 and 0.15 here.
 */
export const DEFAULT_THRESHOLDS = {
  inaccuracy: 0.05,
  mistake: 0.1,
  blunder: 0.15,
  /**
   * A winning chance from 0 to 1, not a loss: about +300 centipawns for the
   * mover, a clean extra piece.
   */
  clearlyWinning: 0.75,
} as const

const RANK: Record<Severity, number> = { inaccuracy: 0, mistake: 1, blunder: 2 }

/** Rook squares that some engines use to write castling as "king takes rook". */
const CASTLING_ROOK_FILE: Record<string, string> = { 'O-O': 'h', 'O-O-O': 'a' }

/** Whether the move played is the engine's best move. */
function isBestMove(move: PlayedMove, best: string | undefined): boolean {
  if (best === undefined) return false
  if (best === move.uci) return true
  const rookFile = CASTLING_ROOK_FILE[move.san.replace(/[+#]$/, '')]
  return rookFile !== undefined && best === move.uci.slice(0, 2) + rookFile + move.uci[3]
}

/**
 * The best move to store when a mate in one was missed: the engine's choice
 * when it mates, otherwise a mating move found on the board. Lichess names no
 * best move when a slower mate remains, because it does not judge such a move.
 */
function matingMove(fen: string, best: string | undefined): string | undefined {
  const mates = matesInOne(new Chess(fen)).map((move) => move.from + move.to + (move.promotion ?? ''))
  return best !== undefined && mates.includes(best) ? best : (mates.sort()[0] ?? best)
}

/**
 * Finds the moves that made the mover's position clearly worse.
 *
 * `evals[i]` is the evaluation of the position before `moves[i]`, from White's
 * point of view, and the last entry is the final position, so `evals` must be
 * one longer than `moves`.
 *
 * For each move the mover's winning chance before and after is compared, both
 * from 0 to 1. The drop decides the severity: 0.05 is an inaccuracy, 0.10 a
 * mistake and 0.15 a blunder. Smaller drops are not flagged. These are the
 * Lichess cut-offs, which Lichess writes as 0.1, 0.2 and 0.3 on its scale
 * from -1 to +1. From an equal position, losing about 55 centipawns is an
 * inaccuracy, about 110 a mistake and about 170 a blunder.
 *
 * Mates are always flagged, whatever the drop:
 * - `missedMate`: the mover had a mate in one and did not give checkmate, even
 *   when a slower mate remains. Or the mover had a longer forced mate before
 *   the move and has none after it: only taking longer over one of those is
 *   not a missed mate.
 * - `allowedMate`: the opponent had no forced mate before the move and has one
 *   after it.
 *
 * A move with either flag is a blunder, unless the mover's winning chance
 * after the move is still at least `clearlyWinning` (0.75, about three pawns
 * up). Then it is a mistake: the win is still there, only slower. An allowed
 * mate leaves the mover with no winning chance, so it is always a blunder.
 *
 * A move that equals the engine's best move for its position is never flagged,
 * and neither is a move that gives checkmate.
 *
 * For a missed mate in one `bestMove` is always a move that mates, also when
 * the evaluation came without a best move.
 */
export function findMistakes(
  moves: PlayedMove[],
  evals: PositionEval[],
  options: FindMistakesOptions = {},
): FlaggedMove[] {
  if (evals.length !== moves.length + 1) {
    throw new Error(
      `Expected ${moves.length + 1} evaluations for ${moves.length} moves (one per position), got ${evals.length}`,
    )
  }
  const thresholds = {
    inaccuracy: options.inaccuracy ?? DEFAULT_THRESHOLDS.inaccuracy,
    mistake: options.mistake ?? DEFAULT_THRESHOLDS.mistake,
    blunder: options.blunder ?? DEFAULT_THRESHOLDS.blunder,
    clearlyWinning: options.clearlyWinning ?? DEFAULT_THRESHOLDS.clearlyWinning,
  }

  const flagged: FlaggedMove[] = []
  moves.forEach((move, index) => {
    const mover = move.color
    if (options.color !== undefined && options.color !== mover) return

    const evalBefore = evals[index]
    const evalAfter = evals[index + 1]
    if (move.san.endsWith('#') || isBestMove(move, evalBefore.best)) return

    const opponent = mover === 'w' ? 'b' : 'w'
    const chanceBefore = winChance(evalBefore, mover, mover)
    const chanceAfter = winChance(evalAfter, mover, opponent)
    const winChanceLoss = Math.max(0, chanceBefore - chanceAfter)

    const mateBefore = forcedMateFor(evalBefore, mover)
    const mateAfter = forcedMateFor(evalAfter, opponent)
    const missedMateInOne = mateBefore === mover && Math.abs(evalBefore.mate ?? 0) === 1
    const missedMate = missedMateInOne || (mateBefore === mover && mateAfter !== mover)
    const allowedMate = mateBefore !== opponent && mateAfter === opponent

    let severity: Severity | undefined
    if (winChanceLoss >= thresholds.blunder) severity = 'blunder'
    else if (winChanceLoss >= thresholds.mistake) severity = 'mistake'
    else if (winChanceLoss >= thresholds.inaccuracy) severity = 'inaccuracy'

    if (missedMate || allowedMate) {
      const mateSeverity: Severity = chanceAfter >= thresholds.clearlyWinning ? 'mistake' : 'blunder'
      if (severity === undefined || RANK[mateSeverity] > RANK[severity]) severity = mateSeverity
    }
    if (severity === undefined) return

    const result: FlaggedMove = {
      ply: move.ply,
      color: mover,
      san: move.san,
      uci: move.uci,
      fenBefore: move.fenBefore,
      fenAfter: move.fenAfter,
      evalBefore,
      evalAfter,
      winChanceLoss,
      severity,
      missedMate,
      allowedMate,
    }
    const best = missedMateInOne ? matingMove(move.fenBefore, evalBefore.best) : evalBefore.best
    if (best !== undefined) result.bestMove = best
    flagged.push(result)
  })
  return flagged
}
