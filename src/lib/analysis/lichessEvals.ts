import { Chess } from 'chess.js'
import type { MoveEval, StoredGame } from '../game'
import { movesFromSan, type PlayedMove } from '../position'
import type { GameAnalysis, PositionEval } from './types'

/**
 * Evaluation used for the standard starting position, which Lichess does not
 * evaluate: a small edge for White, in centipawns.
 */
export const START_POSITION_CP = 15

function hasValue(entry: MoveEval | undefined): entry is MoveEval {
  return entry !== undefined && (entry.cp !== undefined || entry.mate !== undefined)
}

/** The evaluation of a finished position, or `null` when play could go on. */
function finishedEval(fen: string): PositionEval | null {
  const position = new Chess(fen)
  if (position.isCheckmate()) return { mate: 0 }
  if (position.isStalemate() || position.isInsufficientMaterial()) return {}
  return null
}

/**
 * Converts Lichess move evaluations into one evaluation per position.
 *
 * Lichess entry `i` is the evaluation after ply `i`, and its `best` is the
 * move that should have been played instead of ply `i`. The result follows
 * the `GameAnalysis` contract: entry `i` is the position before ply `i`, with
 * `best` as the best move from that position, and the last entry is the final
 * position, so the length is the move count plus 1.
 *
 * `best` is only known for moves Lichess judged inaccurate or worse. Other
 * positions have no `best`.
 *
 * Coverage rule. The result is `null`, meaning the Lichess analysis cannot be
 * used, when any of these holds:
 * - the game has no moves;
 * - there are more Lichess entries than moves;
 * - a position after any move except the last has no entry, or its entry has
 *   neither `cp` nor `mate`;
 * - an entry before the final position says `mate: 0`, which only a finished
 *   game can have.
 *
 * The final position is treated separately, because Lichess often has no
 * entry for it:
 * - checkmate becomes `{ mate: 0 }`, and stalemate or insufficient material
 *   becomes `{}` (no `cp`, no `mate`), whatever Lichess says;
 * - otherwise the Lichess entry is used when it has a value;
 * - otherwise (the game ended by resignation, on time or by agreement and
 *   Lichess stopped one position short) the evaluation of the position before
 *   the last move is repeated. The last move then counts as neutral: it can
 *   never be flagged, because nothing is known about it.
 */
export function positionEvalsFromLichess(moves: PlayedMove[], lichessEvals: MoveEval[]): PositionEval[] | null {
  const count = moves.length
  if (count === 0 || lichessEvals.length > count) return null

  const evals: PositionEval[] = [{ cp: START_POSITION_CP }]
  for (let ply = 0; ply < count - 1; ply++) {
    const entry = lichessEvals[ply]
    if (!hasValue(entry) || entry.mate === 0) return null
    evals.push(toPositionEval(entry))
  }

  const lastEntry = lichessEvals[count - 1]
  const finished = finishedEval(moves[count - 1].fenAfter)
  if (finished !== null) {
    evals.push(finished)
  } else if (hasValue(lastEntry) && lastEntry.mate !== 0) {
    evals.push(toPositionEval(lastEntry))
  } else {
    evals.push(toPositionEval(evals[count - 1]))
  }

  for (let ply = 0; ply < count; ply++) {
    const best = lichessEvals[ply]?.best
    if (best !== undefined) evals[ply].best = best
  }
  return evals
}

/** Copies the value of an evaluation, without the best move. */
function toPositionEval(entry: MoveEval | PositionEval): PositionEval {
  const result: PositionEval = {}
  if (entry.mate !== undefined) result.mate = entry.mate
  else if (entry.cp !== undefined) result.cp = entry.cp
  return result
}

/**
 * Builds the stored analysis of a game from the Lichess computer analysis
 * that was imported with it.
 *
 * Returns `null` when the game has no Lichess analysis or the analysis does
 * not cover the game: see `positionEvalsFromLichess` for the exact rule.
 * Throws when the game's moves are not legal.
 *
 * The last evaluation can be a placeholder. When Lichess has no entry for
 * the final position (`game.evals` is one shorter than the move list, or its
 * last entry has neither `cp` nor `mate`) and that position is not checkmate,
 * stalemate or insufficient material, the final evaluation is a copy of the
 * one before it and says nothing about the last move. The result does not
 * mark this, so a caller with an engine should make the same check on
 * `game.evals` and replace `evals[evals.length - 1]` with a real evaluation
 * of the final position. Every other entry is Lichess data, apart from the
 * fixed value for the start position.
 */
export function analysisFromLichess(game: StoredGame, analysedAt: number = Date.now()): GameAnalysis | null {
  if (!game.evals || game.evals.length === 0) return null
  const evals = positionEvalsFromLichess(movesFromSan(game.moves), game.evals)
  if (evals === null) return null
  return { gameId: game.id, source: 'lichess', evals, analysedAt }
}
