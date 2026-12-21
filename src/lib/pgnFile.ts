import { Chess } from 'chess.js'
import type { Color, GameResult, PlayerInfo, StoredGame } from './game'

/** A PGN tag line such as `[Event "Rated blitz game"]`. */
const TAG_LINE = /^\[[A-Za-z0-9_]+\s+"/

/** Splits the text of a PGN file into one string per game. */
export function splitPgn(text: string): string[] {
  const games: string[] = []
  let current: string[] = []
  let inMoves = false

  const flush = () => {
    const game = current.join('\n').trim()
    if (game) games.push(game)
    current = []
    inMoves = false
  }

  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const isTag = TAG_LINE.test(line)
    if (isTag && inMoves) flush()
    if (!isTag && line.trim()) inMoves = true
    current.push(line)
  }
  flush()
  return games
}

export type PgnOutcome = { kind: 'game'; game: StoredGame } | { kind: 'skipped' } | { kind: 'failed' }

function player(name: string | undefined, elo: string | undefined): PlayerInfo {
  const rating = Number.parseInt(elo ?? '', 10)
  const info: PlayerInfo = { name: name && name !== '?' ? name : 'Unknown' }
  if (Number.isFinite(rating)) info.rating = rating
  return info
}

function playedAt(headers: Record<string, string>): number {
  const date = (headers.UTCDate ?? headers.Date ?? '').replace(/\./g, '-')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 0
  const time = /^\d{2}:\d{2}:\d{2}$/.test(headers.UTCTime ?? '') ? headers.UTCTime : '00:00:00'
  const ms = Date.parse(`${date}T${time}Z`)
  return Number.isNaN(ms) ? 0 : ms
}

function gameResult(value: string | undefined): GameResult {
  return value === '1-0' || value === '0-1' || value === '1/2-1/2' ? value : '*'
}

async function contentId(parts: string[]): Promise<string> {
  const bytes = new TextEncoder().encode(parts.join('|'))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `pgn-${hex}`
}

/**
 * Reads one PGN game for storage.
 *
 * @param username The user's name in the file, used to work out which side
 *   they played. Optional.
 */
export async function gameFromPgn(pgn: string, username?: string): Promise<PgnOutcome> {
  const chess = new Chess()
  try {
    chess.loadPgn(pgn)
  } catch {
    return { kind: 'failed' }
  }

  const headers = chess.getHeaders()
  const variant = headers.Variant?.toLowerCase()
  const moves = chess.history()
  if ((variant && variant !== 'standard') || headers.FEN || moves.length === 0) {
    return { kind: 'skipped' }
  }

  const white = player(headers.White, headers.WhiteElo)
  const black = player(headers.Black, headers.BlackElo)
  const moveText = moves.join(' ')
  const at = playedAt(headers)

  // A game exported from Lichess keeps its Lichess id, so that it is not
  // stored twice when the same game is also imported by username.
  const lichessId = /lichess\.org\/([A-Za-z0-9]{8})/.exec(headers.Site ?? '')?.[1]
  const id = lichessId ?? (await contentId([white.name, black.name, String(at), moveText]))

  const game: StoredGame = {
    id,
    source: 'pgn',
    white,
    black,
    result: gameResult(headers.Result),
    playedAt: at,
    moves: moveText,
  }

  const user = username?.trim().toLowerCase()
  if (user) {
    const color: Color | undefined =
      white.name.toLowerCase() === user ? 'white' : black.name.toLowerCase() === user ? 'black' : undefined
    if (color) game.userColor = color
  }
  if (headers.Opening && headers.Opening !== '?') game.opening = headers.Opening

  return { kind: 'game', game }
}
