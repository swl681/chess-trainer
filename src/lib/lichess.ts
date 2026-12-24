import type { Color, GameResult, MoveEval, PlayerInfo, StoredGame } from './game'
import { parseNdjson } from './ndjson'

const API_BASE = 'https://lichess.org'

/**
 * The earliest moment that Lichess accepts in a request, and the beginning of
 * its history. It answers an earlier one with an error.
 */
export const EARLIEST_GAME = 1_356_998_400_070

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
  /** `ongoing` asks for the games still being played, and only those. Finished games otherwise. */
  only?: 'ongoing'
  /** Only games with a computer analysis on Lichess. */
  analysed?: boolean
  /** Only games of this Lichess category, for example `correspondence`. */
  perfType?: string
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
  { since, until, max, only, analysed, perfType, sort, signal, fetchImpl = fetch }: FetchGamesOptions = {},
): AsyncGenerator<LichessGame> {
  if (!isValidUsername(username)) {
    throw new LichessError('invalid-username', 'That is not a valid Lichess username.')
  }

  const params = new URLSearchParams(only === 'ongoing' ? { ongoing: 'true', finished: 'false' } : DETAILS)
  if (since !== undefined) params.set('since', String(Math.max(since, EARLIEST_GAME)))
  // Lichess takes `until` as the first moment that is no longer wanted.
  if (until !== undefined) params.set('until', String(Math.max(until + 1, EARLIEST_GAME)))
  if (max !== undefined) params.set('max', String(max))
  if (analysed !== undefined) params.set('analysed', String(analysed))
  if (perfType !== undefined) params.set('perfType', perfType)
  if (sort !== undefined) params.set('sort', sort)

  yield* request(`/api/games/user/${encodeURIComponent(username)}?${params}`, username, { signal }, fetchImpl)
}

/** The most games that Lichess sends for one list of ids. */
export const MAX_IDS = 300

/**
 * Streams the games with the given ids, at most `MAX_IDS`. Lichess leaves out
 * ids it does not know, and sends games that are still being played too.
 */
export async function* fetchLichessGamesById(
  ids: readonly string[],
  { signal, fetchImpl = fetch }: Pick<FetchGamesOptions, 'signal' | 'fetchImpl'> = {},
): AsyncGenerator<LichessGame> {
  const init = { method: 'POST', body: ids.join(','), signal }
  yield* request(`/api/games/export/_ids?${new URLSearchParams(DETAILS)}`, 'these ids', init, fetchImpl)
}

/** What the app wants to know about a finished game beyond its moves. */
const DETAILS = { clocks: 'true', evals: 'true', opening: 'true', division: 'true' }

async function* request(
  path: string,
  whose: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): AsyncGenerator<LichessGame> {
  let response: Response
  try {
    response = await fetchImpl(`${API_BASE}${path}`, { ...init, headers: { Accept: 'application/x-ndjson' } })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new LichessError('network', 'Could not reach Lichess. Check your connection and try again.')
  }

  if (response.status === 404) {
    throw new LichessError('not-found', `Lichess did not find games for ${whose}. Check the spelling of the username.`)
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

/** Whether a game is still being played. */
export function isOngoing(game: LichessGame): boolean {
  return game.status === 'created' || game.status === 'started'
}

/** Whether the trainer can use this kind of game: standard chess from the normal starting position. */
export function isStandard(game: LichessGame): boolean {
  return game.variant === 'standard' && !game.initialFen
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
  if (!isStandard(game) || !game.moves) return null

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
