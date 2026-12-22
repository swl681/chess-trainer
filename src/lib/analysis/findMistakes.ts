import type { PlayedMove } from '../position'
import type { FlaggedMove, PositionEval, Severity } from './types'
import { forcedMateFor, winChance } from './winChance'

export interface FindMistakesOptions {
  /** Only flag moves by this side, for example the app's user. Both sides when absent. */
  color?: 'w' | 'b'
  /** Smallest winning chance loss, from 0 to 1, that counts as an inaccuracy. */
  inaccuracy?: number
  /** Smallest winning chance loss that counts as a mistake. */
  mistake?: number
  /** Smallest winning chance loss that counts as a blunder. */
  blunder?: number
  /**
   * A missed or allowed mate is a blunder unless the mover's winning chance
   * after the move is still at least this high. Then it is a mistake.
   */
  clearlyWinning?: number
}

/** The Lichess thresholds on the loss of winning chance. */
export const DEFAULT_THRESHOLDS = {
  inaccuracy: 0.1,
  mistake: 0.2,
  blunder: 0.3,
  /** About +300 centipawns for the mover: a clean extra piece. */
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
 * Finds the moves that made the mover's position clearly worse.
 *
 * `evals[i]` is the evaluation of the position before `moves[i]`, from White's
 * point of view, and the last entry is the final position, so `evals` must be
 * one longer than `moves`.
 *
 * For each move the mover's winning chance before and after is compared. The
 * drop decides the severity: 0.10 is an inaccuracy, 0.20 a mistake and 0.30 a
 * blunder, as on Lichess. Smaller drops are not flagged.
 *
 * Mates are always flagged, whatever the drop:
 * - `missedMate`: the mover had a forced mate before the move and has none
 *   after it. A slower mate is not a missed mate.
 * - `allowedMate`: the opponent had no forced mate before the move and has one
 *   after it.
 *
 * A move with either flag is a blunder, unless the mover's winning chance
 * after the move is still at least `clearlyWinning` (0.75, about three pawns
 * up). Then it is a mistake: the win is still there, only slower. An allowed
 * mate leaves the mover with no winning chance, so it is always a blunder.
 *
 * A move that equals the engine's best move for its position is never flagged.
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
    if (isBestMove(move, evalBefore.best)) return

    const opponent = mover === 'w' ? 'b' : 'w'
    const chanceBefore = winChance(evalBefore, mover, mover)
    const chanceAfter = winChance(evalAfter, mover, opponent)
    const winChanceLoss = Math.max(0, chanceBefore - chanceAfter)

    const mateBefore = forcedMateFor(evalBefore, mover)
    const mateAfter = forcedMateFor(evalAfter, opponent)
    const missedMate = mateBefore === mover && mateAfter !== mover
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
    if (evalBefore.best !== undefined) result.bestMove = evalBefore.best
    flagged.push(result)
  })
  return flagged
}
