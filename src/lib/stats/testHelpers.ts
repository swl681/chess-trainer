/** Small factories for the stored records the statistics tests are built from. */
import type { MistakeLabel } from '../analysis/types'
import type { StoredGame } from '../game'
import type { StoredAnalysis, StoredMistake } from '../store'
import type { ReviewCard } from '../training/types'
import type { StatsSource } from './types'

export const DAY_MS = 86_400_000

/** A stored game: the user is White and won a rapid game, unless `over` says otherwise. */
export function game(id: string, over: Partial<StoredGame> = {}): StoredGame {
  return {
    id,
    source: 'lichess',
    userColor: 'white',
    white: { name: 'white' },
    black: { name: 'black' },
    result: '1-0',
    playedAt: DAY_MS,
    speed: 'rapid',
    moves: 'e4 e5',
    ...over,
  }
}

/** A good analysis of a game, or a failed one when `error` is given. */
export function analysis(gameId: string, error?: string): StoredAnalysis {
  const stored: StoredAnalysis = { gameId, source: 'engine', evals: [], analysedAt: 0 }
  if (error !== undefined) stored.error = error
  return stored
}

/**
 * A stored mistake: a blunder in the middlegame with 300 seconds left and no
 * labels, unless `over` says otherwise. The mover follows from the ply:
 * White moves on even plies.
 */
export function mistake(gameId: string, ply: number, over: Partial<StoredMistake> = {}): StoredMistake {
  return {
    id: `${gameId}:${ply}`,
    gameId,
    playedAt: DAY_MS,
    ply,
    color: ply % 2 === 0 ? 'w' : 'b',
    san: 'e4',
    uci: 'e2e4',
    fenBefore: '',
    fenAfter: '',
    evalBefore: {},
    evalAfter: {},
    winChanceLoss: 0.3,
    severity: 'blunder',
    missedMate: false,
    allowedMate: false,
    labels: [],
    phase: 'middlegame',
    clockSeconds: 300,
    ...over,
  }
}

/** A label that only a newer version of the app knows. */
export const FUTURE_LABEL = 'missed-zwischenzug' as MistakeLabel

/** A review card that was never answered, unless `over` says otherwise. */
export function card(id: string, over: Partial<ReviewCard> = {}): ReviewCard {
  return {
    id,
    kind: 'find-better-move',
    gameId: 'g',
    ply: 0,
    dueAt: 0,
    intervalDays: 0,
    ease: 2.5,
    streak: 0,
    lapses: 0,
    reviews: 0,
    createdAt: 0,
    ...over,
  }
}

export const EMPTY: StatsSource = { games: [], analyses: [], mistakes: [] }

/**
 * Seven games that between them hold every case the statistics tell apart.
 * The expected numbers in the tests are worked out by hand from this list.
 *
 * - g1: White, won, rapid, analysed. User moves: ply 4 blunder (missed
 *   capture and missed fork, opening, 500 s), ply 20 mistake (missed
 *   capture, middlegame, 120 s), ply 30 inaccuracy. Opponent: ply 7 blunder.
 * - g2: Black, lost, blitz, analysed. User moves: ply 19 blunder (missed
 *   mate, middlegame, 30 s), ply 61 blunder (unknown label, no phase, no
 *   clock), ply 41 mistake (no label, endgame, 29.9 s). Opponent: ply 18 blunder.
 * - g3: White, draw, no speed, analysed, no mistakes at all.
 * - g4: side unknown, rapid, analysed, a blunder by each side.
 * - g5: White, lost, analysis failed, with a stray stored blunder.
 * - g6: Black, won, not analysed.
 * - g7: White, no result, bullet, analysed. User move: ply 0 mistake
 *   (missed capture, opening, 121 s).
 */
export function sevenGames(): StatsSource {
  return {
    games: [
      game('g7', { result: '*', speed: 'bullet', playedAt: 4 * DAY_MS }),
      game('g1', { playedAt: DAY_MS }),
      game('g2', { userColor: 'black', speed: 'blitz', playedAt: 2 * DAY_MS }),
      game('g3', { result: '1/2-1/2', speed: undefined, playedAt: 3 * DAY_MS }),
      game('g4', { userColor: undefined, result: '0-1' }),
      game('g5', { result: '0-1' }),
      game('g6', { userColor: 'black', result: '0-1' }),
    ],
    analyses: [
      analysis('g1'),
      analysis('g2'),
      analysis('g3'),
      analysis('g4'),
      analysis('g5', 'The moves could not be replayed'),
      analysis('g7'),
    ],
    mistakes: [
      mistake('g1', 4, { labels: ['missed-capture', 'missed-fork'], phase: 'opening', clockSeconds: 500 }),
      mistake('g1', 7, { labels: ['hung-piece'] }),
      mistake('g1', 20, { severity: 'mistake', labels: ['missed-capture'], clockSeconds: 120 }),
      mistake('g1', 30, { severity: 'inaccuracy', labels: ['missed-threat'] }),
      mistake('g2', 18, { labels: ['hung-piece'] }),
      mistake('g2', 19, { labels: ['missed-mate'], clockSeconds: 30 }),
      mistake('g2', 41, { severity: 'mistake', phase: 'endgame', clockSeconds: 29.9 }),
      mistake('g2', 61, { labels: [FUTURE_LABEL], phase: undefined, clockSeconds: undefined }),
      mistake('g4', 2),
      mistake('g4', 3),
      mistake('g5', 2),
      mistake('g7', 0, { severity: 'mistake', labels: ['missed-capture'], phase: 'opening', clockSeconds: 121 }),
    ],
  }
}

/**
 * `count` analysed games, one per day, with the user as White. Game `n`
 * (from 1) has `blunders(n)` blunders by the user.
 */
export function gamesWithBlunders(
  count: number,
  blunders: (n: number) => number,
): { games: StoredGame[]; analyses: StoredAnalysis[]; mistakes: StoredMistake[] } {
  const source = { games: [] as StoredGame[], analyses: [] as StoredAnalysis[], mistakes: [] as StoredMistake[] }
  for (let n = 1; n <= count; n++) {
    const id = `game${String(n).padStart(3, '0')}`
    source.games.push(game(id, { playedAt: n * DAY_MS }))
    source.analyses.push(analysis(id))
    for (let i = 0; i < blunders(n); i++) source.mistakes.push(mistake(id, 2 * i, { playedAt: n * DAY_MS }))
  }
  return source
}

/** Freezes a value and everything in it, so that a function that changes its input throws. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const inner of Object.values(value)) deepFreeze(inner)
  }
  return value
}
