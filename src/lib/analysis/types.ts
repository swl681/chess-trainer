/**
 * Shared types for game analysis. The engine, mistake detection and mistake
 * classification are built separately against these.
 */

/** Evaluation of one position, always from White's point of view. */
export interface PositionEval {
  /** Centipawns. Absent when the position is a forced mate or the game is over. */
  cp?: number
  /**
   * Moves until forced mate. Positive when White mates, negative when Black
   * mates. 0 when the side to move is already checkmated.
   */
  mate?: number
  /** Best move for the side to move, in UCI notation. Absent when the game is over. */
  best?: string
  /** The line the engine expects, in UCI notation, starting with `best`. */
  pv?: string[]
  /** Search depth reached. */
  depth?: number
}

export interface EvaluateOptions {
  /** Search depth in plies. */
  depth: number
  signal?: AbortSignal
}

/** A chess engine that evaluates one position at a time. */
export interface Engine {
  /**
   * Evaluates a position given as FEN. Rejects with an `AbortError`
   * DOMException when the signal aborts.
   */
  evaluate(fen: string, options: EvaluateOptions): Promise<PositionEval>
  /**
   * Makes the engine forget everything it learned from earlier searches, so
   * that the searches after it give the same results as on a new engine.
   * Runs in turn with the searches, in the order the calls were made. Rejects
   * with an `AbortError` DOMException when the signal aborts. Absent on an
   * engine that remembers nothing.
   */
  newGame?(options?: { signal?: AbortSignal }): Promise<void>
  /** Stops the engine and frees its resources. */
  dispose(): void
}

/** Starts an engine. Gives up and rejects when the signal aborts. */
export type EngineFactory = (options?: { signal?: AbortSignal }) => Promise<Engine>

/** The stored analysis of one game. */
export interface GameAnalysis {
  gameId: string
  /** Where the evaluations came from. */
  source: 'lichess' | 'engine'
  /** Engine depth used. Absent for Lichess evaluations. */
  depth?: number
  /**
   * One evaluation per position: `evals[i]` is the position before ply `i`,
   * and the last entry is the final position. Length is the move count plus 1.
   */
  evals: PositionEval[]
  /** Milliseconds since the epoch. */
  analysedAt: number
}

export type Severity = 'inaccuracy' | 'mistake' | 'blunder'

/** A move that made the mover's position clearly worse. */
export interface FlaggedMove {
  /** Half-move index, starting at 0 for White's first move. */
  ply: number
  color: 'w' | 'b'
  /** The move played, in standard algebraic notation. */
  san: string
  /** The move played, in UCI notation. */
  uci: string
  fenBefore: string
  fenAfter: string
  evalBefore: PositionEval
  evalAfter: PositionEval
  /**
   * The engine's best move from `fenBefore`, in UCI notation, when known. For
   * a missed mate in one, a move that mates.
   */
  bestMove?: string
  /** How much of the mover's winning chance the move gave up, from 0 to 1. */
  winChanceLoss: number
  severity: Severity
  /**
   * The mover had a mate in one and did not play it, or had a longer forced
   * mate and no longer has one.
   */
  missedMate: boolean
  /** The move let the opponent force mate when they could not before. */
  allowedMate: boolean
}

/** What kind of mistake a flagged move was. A move can have several labels. */
export type MistakeLabel =
  | 'hung-piece'
  | 'missed-capture'
  | 'missed-threat'
  | 'missed-mate'
  | 'allowed-mate'
  | 'missed-fork'
  | 'missed-pin'
  | 'missed-skewer'
  | 'missed-discovered-attack'

export type GamePhase = 'opening' | 'middlegame' | 'endgame'
