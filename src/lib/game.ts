export type Color = 'white' | 'black'
export type GameResult = '1-0' | '0-1' | '1/2-1/2' | '*'

export interface PlayerInfo {
  name: string
  rating?: number
}

/** Engine evaluation of the position after a move, from White's point of view. */
export interface MoveEval {
  /** Centipawns. Absent when the position is a forced mate. */
  cp?: number
  /** Moves until forced mate. Positive when White mates. */
  mate?: number
  /** Best move in UCI notation, present when the played move was inaccurate. */
  best?: string
}

/** A finished game from the standard starting position, as kept in the browser. */
export interface StoredGame {
  /** Lichess game id, or `pgn-<hash>` for uploads from elsewhere. */
  id: string
  source: 'lichess' | 'pgn'
  /** Lowercased Lichess username this game was imported for. */
  importedFor?: string
  /** The side the app's user played, when known. */
  userColor?: Color
  white: PlayerInfo
  black: PlayerInfo
  result: GameResult
  /** Start time in milliseconds since the epoch. 0 when unknown. */
  playedAt: number
  /** Lichess speed category, for example "blitz". */
  speed?: string
  rated?: boolean
  opening?: string
  /** Moves in standard algebraic notation, separated by spaces. */
  moves: string
  /** Clock after each move, in centiseconds. */
  clocks?: number[]
  /** Time control in seconds. */
  clock?: { initial: number; increment: number }
  /** Lichess computer analysis, one entry per move, when the game has one. */
  evals?: MoveEval[]
  /** Plies at which Lichess says the middlegame and endgame begin. */
  division?: { middle?: number; end?: number }
}

export interface ImportSummary {
  /** Games stored for the first time. */
  added: number
  /** Games that were already stored. */
  duplicates: number
  /** Games left out: variants, custom start positions, or no moves. */
  skipped: number
  /** Games that could not be read. */
  failed: number
  /** Games stored earlier whose side was unknown and is known now. Absent when there are none. */
  sidesSet?: number
  /** Uploaded games for which the side of the user is not known. Absent when there are none. */
  sideUnknown?: number
  /**
   * Set when games between two imported spans of time are still missing (see
   * `ImportGap`): `more` when the import reached its limit first, `failed`
   * when they could not be downloaded. The next import goes on with them.
   */
  gapLeft?: 'more' | 'failed'
}

export const emptySummary = (): ImportSummary => ({ added: 0, duplicates: 0, skipped: 0, failed: 0 })

/** Whether two move lists are the same moves. Check and mate signs do not count. */
export function sameMoves(a: string, b: string): boolean {
  return a === b || a.replace(/[+#]/g, '') === b.replace(/[+#]/g, '')
}

/**
 * Whose game it is: the Lichess username it was imported for, or for an
 * upload the player on the user's side. `key` is lowercased and the same for
 * both, `name` is for display. Null when the side is not known.
 */
export function gameOwner(game: StoredGame): { key: string; name: string } | null {
  const player = game.userColor && game[game.userColor].name
  const key = game.importedFor ?? player?.toLowerCase()
  if (key === undefined) return null
  return { key, name: player?.toLowerCase() === key ? player : key }
}
