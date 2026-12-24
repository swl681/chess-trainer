/**
 * Judges the user's answer to a drill and words the feedback. Moves in
 * messages are written in standard algebraic notation.
 */
import { Chess, type Move } from 'chess.js'
import { DEFAULT_THRESHOLDS } from '../analysis/findMistakes'
import type { Engine, PositionEval } from '../analysis/types'
import { forcedMateFor, winChance } from '../analysis/winChance'
import { matesInOne } from '../classify/board'
import { SHORT_MATE_MOVES, engineMove, legalMove } from './drills'
import type { DrillResult, FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill, Uci } from './types'

/** Default search depth for judging a move that is not the stored best move. */
export const JUDGE_DEPTH = 10

/**
 * Default margin for accepting another move: the loss of winning chance at
 * which a move starts to count as an inaccuracy.
 */
export const JUDGE_MARGIN = DEFAULT_THRESHOLDS.inaccuracy

export interface JudgeOptions {
  /** Search depth in plies for both positions. Default 10. */
  depth?: number
  /**
   * How much lower the user's winning chance, from 0 to 1, may be after the
   * attempt than after the best move and still be accepted. The attempt is
   * accepted when the difference is below the margin, not when it equals it.
   * Default 0.05.
   */
  margin?: number
  signal?: AbortSignal
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

/** The notation of a move for a message, or the UCI text when it is not legal. */
function sanOf(fen: string, uci: Uci): string {
  return legalMove(new Chess(fen), uci)?.san ?? uci
}

/**
 * The evaluation of the position after a move. A position with no legal
 * moves, or one that is drawn by insufficient material, is not sent to the
 * engine.
 */
async function evaluateAfter(move: Move, engine: Engine, depth: number, signal?: AbortSignal): Promise<PositionEval> {
  const position = new Chess(move.after)
  if (position.isCheckmate()) return { mate: 0 }
  if (position.isStalemate() || position.isInsufficientMaterial()) return {}
  return engine.evaluate(move.after, { depth, signal })
}

/**
 * Judges an attempt at a "find the better move" drill.
 *
 * In order:
 * 1. A move that is not legal is wrong. Castling may be written as the king
 *    move (e1g1) or as king takes rook (e1h1).
 * 2. A move that gives checkmate is correct.
 * 3. The move played in the game is wrong, and the message says so.
 * 4. When there is a mate in one, every other move is wrong, whatever it wins
 *    and even when a slower mate remains. No engine is needed for that.
 * 5. The stored best move is correct.
 * 6. Without an engine every other move is wrong.
 * 7. With an engine, the position after the attempt and the position after
 *    the best move are searched to `depth` (10), the attempt first. The engine
 *    is told to forget earlier searches before that, so that the same attempt
 *    always gets the same verdict. The attempt is wrong when it gives the
 *    opponent a forced mate and the best move does not. It is also wrong when the best move is the start of a
 *    short forced mate for the user (a mate in `SHORT_MATE_MOVES`, 2, that
 *    starts with a check, counted from the drill's position) and the attempt
 *    keeps no forced mate at all. Next to any other mate a move is judged by
 *    the winning chance. Otherwise the attempt is correct when the user's
 *    winning chance after it is less than `margin` (0.05) below the winning
 *    chance after the best move.
 *    Evaluations are from White's point of view and are turned into the
 *    user's winning chance, whichever colour the user has.
 *
 * On a wrong answer `showUci` is the best move, which is a mating move when
 * there is a mate in one.
 *
 * Rejects with an `AbortError` DOMException when the signal aborts, also when
 * it was already aborted and no search would have been needed, and with the
 * engine's error when a search fails.
 */
export async function judgeFindBetterMove(
  drill: FindBetterMoveDrill,
  attemptUci: Uci,
  engine?: Engine,
  options: JudgeOptions = {},
): Promise<DrillResult> {
  const { depth = JUDGE_DEPTH, margin = JUDGE_MARGIN, signal } = options
  if (signal?.aborted) throw abortError()

  const chess = new Chess(drill.fen)
  const user = chess.turn()
  const opponent = user === 'w' ? 'b' : 'w'
  const stored = legalMove(chess, drill.bestUci)
  const mates = matesInOne(chess)
  const best = mates.length > 0 && !stored?.san.endsWith('#') ? mates[0] : stored
  const bestUci = best ? best.from + best.to + (best.promotion ?? '') : drill.bestUci
  const bestSan = best?.san ?? drill.bestUci
  const wrong = (message: string): DrillResult => ({ correct: false, message, showUci: bestUci })

  // Castling may arrive written as king takes rook.
  const attempt = engineMove(chess, attemptUci)
  if (!attempt) return wrong(`That is not a legal move. The best move was ${bestSan}.`)
  const attempted = attempt.from + attempt.to + (attempt.promotion ?? '')
  if (attempted === drill.bestUci && best === stored) return { correct: true, message: 'Correct.' }
  if (attempt.san.endsWith('#')) return { correct: true, message: 'Correct, that is checkmate.' }
  if (attempted === drill.playedUci) {
    return wrong(`That is the move you played in the game. The best move was ${bestSan}.`)
  }
  if (mates.length > 0) return wrong(`That misses a mate in one. The best move was ${bestSan}.`)
  const notQuite = wrong(`Not quite. The best move was ${bestSan}.`)
  if (!engine || !best) return notQuite

  await engine.newGame?.({ signal })
  const afterAttempt = await evaluateAfter(attempt, engine, depth, signal)
  const afterBest = await evaluateAfter(best, engine, depth, signal)
  if (signal?.aborted) throw abortError()
  const searched = { attempt: afterAttempt, best: afterBest }
  // In both positions the opponent is to move. The mate rules are those of
  // `findMistakes`: winning chance alone cannot tell a mate from a big edge.
  const mateAfterAttempt = forcedMateFor(afterAttempt, opponent)
  const mateAfterBest = forcedMateFor(afterBest, opponent)
  if (mateAfterAttempt === opponent && mateAfterBest !== opponent) {
    return { ...wrong(`That allows mate. The best move was ${bestSan}.`), searched }
  }
  // After the best move the user needs one move fewer than before it. Only a
  // short mate has to be found, as in `findBetterMoveDrills`: a mate in two
  // that starts with a check (a mate in one was dealt with above). Next to any
  // other mate, another winning move is judged by the winning chance below.
  const movesLeft = Math.abs(afterBest.mate ?? Infinity)
  const shortMate = movesLeft <= SHORT_MATE_MOVES - 1 && best.san.endsWith('+')
  if (mateAfterBest === user && mateAfterAttempt !== user && shortMate) {
    return { ...wrong(`That lets the mate slip. The best move was ${bestSan}.`), searched }
  }
  const loss = winChance(afterBest, user, opponent) - winChance(afterAttempt, user, opponent)
  if (loss < margin) {
    return { correct: true, message: `Good, that also works. The engine's choice was ${bestSan}.`, searched }
  }
  return { ...notQuite, searched }
}

/**
 * Judges an answer to a "spot the threat" drill: correct when the move is one
 * of the drill's threats. The message names the threat, and on a wrong answer
 * `showUci` is the first threat.
 */
export function judgeSpotThreat(drill: SpotThreatDrill, attemptUci: Uci): DrillResult {
  if (drill.threats.includes(attemptUci)) {
    return { correct: true, message: `Correct. ${sanOf(drill.threatFen, attemptUci)} was the threat.` }
  }
  const first = drill.threats[0]
  return {
    correct: false,
    message: `Not quite. The threat was ${sanOf(drill.threatFen, first)}.`,
    showUci: first,
  }
}

/**
 * Judges an answer to a "safe or blunder" drill: correct when it matches
 * `isBlunder`. When the move was a blunder the message names the refutation
 * and `showUci` is the refutation, whether the answer was right or wrong.
 * When it was safe the message says so.
 */
export function judgeSafeOrBlunder(drill: SafeOrBlunderDrill, answer: 'safe' | 'blunder'): DrillResult {
  const correct = (answer === 'blunder') === drill.isBlunder
  if (!drill.isBlunder) {
    return { correct, message: `${correct ? 'Correct.' : 'Not quite.'} ${drill.candidateSan} was safe.` }
  }
  const result: DrillResult = { correct, message: correct ? 'Correct.' : 'Not safe.' }
  if (drill.refutationUci !== undefined) {
    const candidate = legalMove(new Chess(drill.fen), drill.candidateUci)
    const refutation = candidate ? sanOf(candidate.after, drill.refutationUci) : drill.refutationUci
    result.message += ` It loses to ${refutation}.`
    result.showUci = drill.refutationUci
  }
  return result
}
