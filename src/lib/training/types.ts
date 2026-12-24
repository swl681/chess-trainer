/**
 * Shared types for the trainer. The board, the review scheduler and the
 * drills are built separately against these.
 */
import type { MistakeLabel, PositionEval } from '../analysis/types'

export type DrillKind = 'find-better-move' | 'spot-threat' | 'safe-or-blunder'

export type BoardColor = 'white' | 'black'

/** A move on the board, in UCI notation, for example "g1f3" or "a7a8q". */
export type Uci = string

interface DrillBase {
  /** `${kind}:${gameId}:${ply}`. Also the id of the review card for this drill. */
  id: string
  gameId: string
  /** The ply of the user's move that the drill is built from. */
  ply: number
  /** The side the user played, shown at the bottom of the board. */
  orientation: BoardColor
  /** The labels of the mistake the drill came from. Empty for a safe move. */
  labels: MistakeLabel[]
}

/** What the analysis said before and after a move. */
export interface MoveEvals {
  before: PositionEval
  after: PositionEval
}

/** The user's own position before a mistake: find a better move than the one played. */
export interface FindBetterMoveDrill extends DrillBase {
  kind: 'find-better-move'
  /** The position before the mistake, with the user to move. */
  fen: string
  /** The move the user played in the game. */
  playedUci: Uci
  playedSan: string
  /** The engine's best move. */
  bestUci: Uci
  /** The stored evaluations before and after the move played, for the explanation. */
  evals?: MoveEvals
}

/**
 * The position before a mistake where the opponent already had a threat:
 * show what the opponent would do if the user did nothing.
 */
export interface SpotThreatDrill extends DrillBase {
  kind: 'spot-threat'
  /** The position before the mistake, with the user to move. */
  fen: string
  /** The same position with the opponent to move, used to play the threat. */
  threatFen: string
  /** Every opponent move that counts as a correct answer. Never empty. */
  threats: Uci[]
}

/** A move the user played, good or bad: decide whether it was safe. */
export interface SafeOrBlunderDrill extends DrillBase {
  kind: 'safe-or-blunder'
  /** The position before the move, with the user to move. */
  fen: string
  /** The move the user played in the game. */
  candidateUci: Uci
  candidateSan: string
  /** True when the move was a blunder or mistake. */
  isBlunder: boolean
  /** The opponent's reply that punishes the move. Present when `isBlunder`. */
  refutationUci?: Uci
  /** The stored evaluations before and after the move, for the explanation. */
  evals?: MoveEvals
}

export type Drill = FindBetterMoveDrill | SpotThreatDrill | SafeOrBlunderDrill

/** The review state of one drill, kept between sessions. */
export interface ReviewCard {
  /** The drill id. */
  id: string
  kind: DrillKind
  gameId: string
  ply: number
  /** When the card is next due, in milliseconds since the epoch. */
  dueAt: number
  /** Days until the next review after the last answer. 0 for a new card. */
  intervalDays: number
  /** Multiplier applied to the interval after a correct answer. */
  ease: number
  /** Correct answers in a row. */
  streak: number
  /** Times the card was answered wrongly. */
  lapses: number
  /** Total answers. */
  reviews: number
  createdAt: number
  lastReviewedAt?: number
  /**
   * Start time of the game, in milliseconds since the epoch. 0 when the game
   * has no date. Absent on cards made before this was recorded: see
   * `loadDueCards`, which looks it up.
   */
  playedAt?: number
}

/** The outcome of one attempt at a drill. */
export interface DrillResult {
  correct: boolean
  /** Short text for the user, for example why the move fails. */
  message: string
  /** A move to show on the board as the answer or the refutation, when there is one. */
  showUci?: Uci
  /**
   * The engine's evaluations after the attempt and after the best move, when
   * the attempt had to be searched.
   */
  searched?: { attempt: PositionEval; best: PositionEval }
}
