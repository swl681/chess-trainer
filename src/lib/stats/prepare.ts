/**
 * The shared first step of every game statistic: decides which games count
 * and collects the user's own blunders and mistakes in them.
 */
import type { StoredGame } from '../game'
import type { StoredMistake } from '../store'
import type { GameCounts, StatsSource } from './types'

/** One blunder or mistake by the user in an analysed game. */
export interface UserMove {
  mistake: StoredMistake
  /** Index of the game in `Prepared.games`. */
  gameIndex: number
  blunder: boolean
}

export interface Prepared {
  counts: GameCounts
  /** Every stored game once, in the given order. */
  stored: StoredGame[]
  /** The analysed games with a known side: the dated ones oldest first, then the undated ones. */
  games: StoredGame[]
  /** How many of `games` have a known date. They are the first entries of `games`. */
  datedGames: number
  /** The user's blunders and mistakes in `games`, in the given order. */
  moves: UserMove[]
  /** The user's inaccuracies in `games`. */
  inaccuracies: number
}

/**
 * Sorts the stored records into what the statistics count. One pass over
 * each array and one sort of the games.
 *
 * - A game counts as analysed when it has an analysis without `error` and a
 *   known `userColor`. With an `error` it is failed, whatever its side.
 *   With a good analysis and no `userColor` it is side unknown.
 * - A mistake counts when its game is analysed and its `color` is the
 *   user's. Mistakes of other games, and analyses without a stored game,
 *   are ignored.
 * - A game id that occurs twice is counted once, the first time. Of two
 *   analyses of one game the last one counts.
 * - Analysed games are ordered by start time, then by id. Games with an
 *   unknown start time (see `isDated`) come after all the others.
 */
export function prepare(source: StatsSource): Prepared {
  const failedByGame = new Map<string, boolean>()
  for (const analysis of source.analyses) failedByGame.set(analysis.gameId, analysis.error !== undefined)

  const counts: GameCounts = { stored: 0, analysed: 0, sideUnknown: 0, failed: 0, notAnalysed: 0 }
  const seen = new Set<string>()
  const stored: StoredGame[] = []
  const games: StoredGame[] = []
  for (const game of source.games) {
    if (seen.has(game.id)) continue
    seen.add(game.id)
    stored.push(game)
    counts.stored++
    const failed = failedByGame.get(game.id)
    if (failed === undefined) counts.notAnalysed++
    else if (failed) counts.failed++
    else if (game.userColor === undefined) counts.sideUnknown++
    else {
      counts.analysed++
      games.push(game)
    }
  }
  let datedGames = 0
  for (const game of games) if (isDated(game)) datedGames++
  games.sort((a, b) => {
    const aDated = isDated(a)
    if (aDated !== isDated(b)) return aDated ? -1 : 1
    return (aDated ? a.playedAt - b.playedAt : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })

  const indexById = new Map<string, number>()
  games.forEach((game, index) => indexById.set(game.id, index))

  const moves: UserMove[] = []
  let inaccuracies = 0
  for (const mistake of source.mistakes) {
    const gameIndex = indexById.get(mistake.gameId)
    if (gameIndex === undefined) continue
    if (mistake.color !== (games[gameIndex].userColor === 'white' ? 'w' : 'b')) continue
    if (mistake.severity === 'inaccuracy') inaccuracies++
    else if (mistake.severity === 'blunder' || mistake.severity === 'mistake') {
      moves.push({ mistake, gameIndex, blunder: mistake.severity === 'blunder' })
    }
  }
  return { counts, stored, games, datedGames, moves, inaccuracies }
}

/** True when the start time of a game is known: `playedAt` is a positive, finite number. */
export function isDated(game: Pick<StoredGame, 'playedAt'>): boolean {
  return Number.isFinite(game.playedAt) && game.playedAt > 0
}

/** `a / b`, and 0 when `b` is 0. */
export function ratio(a: number, b: number): number {
  return b > 0 ? a / b : 0
}
