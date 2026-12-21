import { Chess } from 'chess.js'
import type { Color, GameResult, PlayerInfo, StoredGame } from './game'

/** A PGN tag line such as `[Event "Rated blitz game"]`. */
const TAG_LINE = /^\[[A-Za-z0-9_]+\s+"/

/** A line that ends a game's moves, such as `... 34. Qxf7# 1-0`. */
const RESULT_AT_END = /(?:1-0|0-1|1\/2-1\/2|\*)\s*$/

/** Splits the text of a PGN file into one string per game. */
export function splitPgn(text: string): string[] {
  const games: string[] = []
  let current: string[] = []
  let inMoves = false
  let tagsEnded = false
  let lastLine = ''

  const flush = () => {
    const game = current.join('\n').trim()
    if (game) games.push(game)
    current = []
    inMoves = false
    tagsEnded = false
  }

  for (const line of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')) {
    const isTag = TAG_LINE.test(line)
    const isBlank = !line.trim()
    if (isBlank) {
      // A blank line after a result ends a game even when the next one has no
      // tags. A blank line after tags ends the tag section.
      if (inMoves && RESULT_AT_END.test(lastLine)) flush()
      else if (!inMoves && current.some((entry) => entry.trim())) tagsEnded = true
    } else {
      // Tags after moves, or after a tag section with no moves, start a new game.
      if (isTag && (inMoves || tagsEnded)) flush()
      if (!isTag) inMoves = true
      lastLine = line
    }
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

/**
 * A stable id for a game that has no Lichess id, from a 64-bit FNV-1a hash of
 * its content. It only needs to tell a user's own games apart.
 */
function contentId(parts: string[]): string {
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(parts.join('|'))) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  }
  return `pgn-${hash.toString(16).padStart(16, '0')}`
}

/** Matches the address of a Lichess game and captures its 8 character id. */
const LICHESS_GAME_URL = /^https?:\/\/lichess\.org\/([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?:\/(?:white|black))?\/?$/

/**
 * Reads one PGN game for storage.
 *
 * @param username The user's name in the file, used to work out which side
 *   they played. Optional.
 */
export function gameFromPgn(pgn: string, username?: string): PgnOutcome {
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
  const lichessId = LICHESS_GAME_URL.exec(headers.Site?.trim() ?? '')?.[1]
  const id = lichessId ?? contentId([white.name, black.name, String(at), moveText])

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
