import { Chess } from 'chess.js'
import type { StoredGame } from '../game'
import { movesFromSan, type PlayedMove } from '../position'
import { findMistakes } from './findMistakes'
import { analysisFromLichess } from './lichessEvals'
import type { Engine, FlaggedMove, GameAnalysis, PositionEval } from './types'

/** Engine search depth used when none is given. */
export const DEFAULT_DEPTH = 10

/** Thrown when a stored game's moves cannot be replayed, so it can never be analysed. */
export class UnreadableGameError extends Error {
  constructor(gameId: string, detail: string) {
    super(`Game ${gameId} cannot be replayed: ${detail}`)
    this.name = 'UnreadableGameError'
  }
}

export interface AnalyseGameOptions {
  /**
   * Gives the engine. Called at most once, and only when a position has to be
   * searched, so a game that Lichess analysed completely never starts one.
   * Without it, only games with a usable Lichess analysis can be analysed.
   */
  getEngine?: () => Engine | Promise<Engine>
  /** Engine search depth in plies. Default 10. */
  depth?: number
  signal?: AbortSignal
  /**
   * Called after each position is evaluated. `positions` is the number of
   * positions in the game: the move count plus 1.
   */
  onProgress?: (done: number, positions: number) => void
  /** The clock, for tests. */
  now?: () => number
}

export interface AnalysedGame {
  analysis: GameAnalysis
  /** The flagged moves: the user's when their colour is known, otherwise both sides'. */
  mistakes: FlaggedMove[]
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

/** The evaluation of a position with no legal moves, or `null` when play could go on. */
function finishedEval(fen: string): PositionEval | null {
  const position = new Chess(fen)
  if (position.isCheckmate()) return { mate: 0 }
  if (position.isStalemate()) return {}
  return null
}

/**
 * Whether the last Lichess evaluation is the placeholder described at
 * `analysisFromLichess`: Lichess has no value for the final position and the
 * game did not end on the board.
 */
function hasPlaceholderFinalEval(game: StoredGame, moves: PlayedMove[]): boolean {
  const last = game.evals?.[moves.length - 1]
  if (last !== undefined && last.mate !== 0 && (last.cp !== undefined || last.mate !== undefined)) return false
  const position = new Chess(moves[moves.length - 1].fenAfter)
  return !position.isCheckmate() && !position.isStalemate() && !position.isInsufficientMaterial()
}

/**
 * Analyses one stored game: evaluates every position and flags the moves
 * that made the mover's position clearly worse.
 *
 * The Lichess computer analysis is used when the game carries a complete
 * one. Its final evaluation can be a placeholder (see `analysisFromLichess`),
 * and then the final position is searched with the engine when there is one.
 * Without an engine the placeholder stays and the last move cannot be flagged.
 *
 * Otherwise every position is searched with the engine at a fixed depth, one
 * after the other. A final position with no legal moves is not sent to the
 * engine: checkmate is `{ mate: 0 }` and stalemate is `{}`.
 *
 * The engine is told to forget earlier games before its first search, so the
 * result depends on this game alone and not on what was analysed before it.
 *
 * Only the user's moves are flagged when `game.userColor` is known. Both
 * sides' moves are flagged otherwise.
 *
 * Rejects with an `AbortError` DOMException when the signal aborts, with an
 * `UnreadableGameError` when the moves are not legal, and with the engine's
 * error when a search fails. Nothing is stored here.
 */
export async function analyseGame(game: StoredGame, options: AnalyseGameOptions = {}): Promise<AnalysedGame> {
  const { getEngine, depth = DEFAULT_DEPTH, signal, onProgress, now = Date.now } = options
  if (signal?.aborted) throw abortError()

  let moves: PlayedMove[]
  try {
    moves = movesFromSan(game.moves)
  } catch (error) {
    throw new UnreadableGameError(game.id, error instanceof Error ? error.message : String(error))
  }
  const positions = moves.length + 1

  let engine: Engine | undefined
  const search = async (fen: string): Promise<PositionEval> => {
    if (!engine) {
      engine = await getEngine!()
      // The engine may have been starting while the caller gave up.
      if (signal?.aborted) throw abortError()
      // What the engine remembers of other games would change the result.
      await engine.newGame?.({ signal })
    }
    return engine.evaluate(fen, { depth, signal })
  }

  let analysis = analysisFromLichess(game, now())
  if (analysis !== null) {
    if (getEngine && hasPlaceholderFinalEval(game, moves)) {
      analysis.evals[moves.length] = await search(moves[moves.length - 1].fenAfter)
    }
    onProgress?.(positions, positions)
  } else {
    if (!getEngine) throw new Error(`Game ${game.id} has no Lichess analysis and no engine was given`)
    const fens = moves.length === 0 ? [new Chess().fen()] : [moves[0].fenBefore, ...moves.map((move) => move.fenAfter)]
    const evals: PositionEval[] = []
    for (const [index, fen] of fens.entries()) {
      const finished = index === fens.length - 1 ? finishedEval(fen) : null
      evals.push(finished ?? (await search(fen)))
      onProgress?.(index + 1, positions)
    }
    analysis = { gameId: game.id, source: 'engine', depth, evals, analysedAt: now() }
  }

  const color = game.userColor === 'white' ? 'w' : game.userColor === 'black' ? 'b' : undefined
  const mistakes = findMistakes(moves, analysis.evals, color ? { color } : {})
  return { analysis, mistakes }
}
