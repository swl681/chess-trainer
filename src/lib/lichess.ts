import type { Color, GameResult, MoveEval, PlayerInfo, StoredGame } from './game'
import { parseNdjson } from './ndjson'

const API_BASE = 'https://lichess.org'

/** Lichess usernames: 2 to 30 letters, digits, underscores or hyphens. */
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/

export function isValidUsername(username: string): boolean {
  return USERNAME.test(username)
}

export type LichessErrorKind = 'invalid-username' | 'not-found' | 'rate-limited' | 'network' | 'server'

export class LichessError extends Error {
  readonly kind: LichessErrorKind
  /** The HTTP status of the answer, for the kind `server`. */
  readonly status?: number

  constructor(kind: LichessErrorKind, message: string, status?: number) {
    super(message)
    this.name = 'LichessError'
    this.kind = kind
    this.status = status
  }
}

interface LichessPlayer {
  user?: { name: string; id: string }
  rating?: number
  aiLevel?: number
}

/** The fields of a Lichess game export that the app reads. */
export interface LichessGame {
  id: string
  rated: boolean
  variant: string
  speed: string
  createdAt: number
  status: string
  players: { white: LichessPlayer; black: LichessPlayer }
  initialFen?: string
  winner?: Color
  opening?: { name: string }
  moves?: string
  clock?: { initial: number; increment: number }
  clocks?: number[]
  analysis?: { eval?: number; mate?: number; best?: string }[]
  division?: { middle?: number; end?: number }
}

export interface FetchGamesOptions {
  /** Only games played at or after this time, in milliseconds. */
  since?: number
  /** Only games played at or before this time, in milliseconds. */
  until?: number
  /** Stop after this many games. */
  max?: number
  /** Order of the games. Lichess sends the newest first unless asked otherwise. */
  sort?: 'dateAsc' | 'dateDesc'
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/**
 * Streams a user's games from the Lichess public API.
 * No account or token is needed.
 */
export async function* fetchLichessGames(
  username: string,
  { since, until, max, sort, signal, fetchImpl = fetch }: FetchGamesOptions = {},
): AsyncGenerator<LichessGame> {
  if (!isValidUsername(username)) {
    throw new LichessError('invalid-username', 'That is not a valid Lichess username.')
  }

  const params = new URLSearchParams({
    clocks: 'true',
    evals: 'true',
    opening: 'true',
    division: 'true',
  })
  if (since !== undefined) params.set('since', String(since))
  if (until !== undefined) params.set('until', String(until))
  if (max !== undefined) params.set('max', String(max))
  if (sort !== undefined) params.set('sort', sort)

  let response: Response
  try {
    response = await fetchImpl(`${API_BASE}/api/games/user/${encodeURIComponent(username)}?${params}`, {
      headers: { Accept: 'application/x-ndjson' },
      signal,
    })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new LichessError('network', 'Could not reach Lichess. Check your connection and try again.')
  }

  if (response.status === 404) {
    throw new LichessError('not-found', `Lichess did not find games for ${username}. Check the spelling of the username.`)
  }
  if (response.status === 429) {
    throw new LichessError('rate-limited', 'Lichess is limiting requests. Wait a minute and try again.')
  }
  if (!response.ok || !response.body) {
    throw new LichessError('server', `Lichess returned an error (HTTP ${response.status}).`, response.status)
  }

  try {
    yield* parseNdjson<LichessGame>(response.body)
  } catch (error) {
    if (isAbort(error) || error instanceof LichessError) throw error
    throw new LichessError('network', 'The download from Lichess was interrupted. Import again to continue.')
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

const UNFINISHED = new Set(['created', 'started', 'aborted', 'noStart', 'unknownFinish'])

function playerInfo(player: LichessPlayer): PlayerInfo {
  const name = player.user?.name ?? (player.aiLevel ? `Stockfish level ${player.aiLevel}` : 'Anonymous')
  return player.rating === undefined ? { name } : { name, rating: player.rating }
}

function result(game: LichessGame): GameResult {
  if (game.winner === 'white') return '1-0'
  if (game.winner === 'black') return '0-1'
  return UNFINISHED.has(game.status) ? '*' : '1/2-1/2'
}

/**
 * Converts a Lichess game for storage. Returns null for games the trainer
 * cannot use: variants, custom start positions and games without moves.
 */
export function toStoredGame(game: LichessGame, username: string): StoredGame | null {
  if (game.variant !== 'standard' || game.initialFen || !game.moves) return null

  const user = username.toLowerCase()
  const userColor: Color | undefined =
    game.players.white.user?.id === user ? 'white' : game.players.black.user?.id === user ? 'black' : undefined

  const stored: StoredGame = {
    id: game.id,
    source: 'lichess',
    importedFor: user,
    white: playerInfo(game.players.white),
    black: playerInfo(game.players.black),
    result: result(game),
    playedAt: game.createdAt,
    speed: game.speed,
    rated: game.rated,
    moves: game.moves,
  }
  if (userColor) stored.userColor = userColor
  if (game.opening) stored.opening = game.opening.name
  if (game.clocks) stored.clocks = game.clocks
  if (game.clock) stored.clock = { initial: game.clock.initial, increment: game.clock.increment }
  if (game.division) stored.division = game.division
  if (game.analysis) {
    stored.evals = game.analysis.map((entry) => {
      const moveEval: MoveEval = {}
      if (entry.eval !== undefined) moveEval.cp = entry.eval
      if (entry.mate !== undefined) moveEval.mate = entry.mate
      if (entry.best !== undefined) moveEval.best = entry.best
      return moveEval
    })
  }
  return stored
}
