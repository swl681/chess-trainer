/**
 * The overview and the breakdowns of the user's blunders and mistakes. Pure
 * functions over arrays of stored records: no storage and no clock.
 */
import { MISTAKE_LABELS, knownLabels } from '../analysis/mistakeDetails'
import type { GamePhase } from '../analysis/types'
import {
  CLOCK_KEYS,
  CLOCK_NAMES,
  MISTAKE_LABEL_NAMES,
  MOVE_NUMBER_BUCKETS,
  OTHER_KEY,
  OTHER_LABEL,
  PHASE_NAMES,
  SPEED_NAMES,
  UNKNOWN_KEY,
  UNKNOWN_LABEL,
  speedLabel,
  type ClockKey,
} from './labels'
import { prepare, ratio, type Prepared, type UserMove } from './prepare'
import type { Breakdown, BreakdownRow, Overview, ResultCounts, SpeedBreakdown, SpeedRow, StatsSource } from './types'

/** Under this many seconds on the clock counts as "under 30 seconds". */
export const LOW_CLOCK_SECONDS = 30
/** More than this many seconds on the clock counts as "more than 2 minutes". */
export const AMPLE_CLOCK_SECONDS = 120

/** Starts the key of every speed row except "Unknown", for example "speed:rapid". */
export const SPEED_KEY_PREFIX = 'speed:'

const PHASES: readonly GamePhase[] = ['opening', 'middlegame', 'endgame']
const SPEED_ORDER: readonly string[] = Object.keys(SPEED_NAMES)

/**
 * The headline numbers: how many games are stored and what state they are
 * in, the user's results, and the user's blunders, mistakes and inaccuracies
 * in the analysed games with their rates per game.
 *
 * The results count every stored game, analysed or not. The mistakes count
 * only the user's own moves in games with a good analysis and a known side,
 * and a game without any mistake still counts as a game in the rates.
 */
export function overview(source: StatsSource): Overview {
  return overviewOf(prepare(source))
}

/** See `overview`. */
export function overviewOf(prepared: Prepared): Overview {
  const results: ResultCounts = { wins: 0, losses: 0, draws: 0, other: 0 }
  for (const game of prepared.stored) {
    if (game.userColor === undefined || game.result === '*') results.other++
    else if (game.result === '1/2-1/2') results.draws++
    else if ((game.result === '1-0') === (game.userColor === 'white')) results.wins++
    else results.losses++
  }

  const games = prepared.counts.analysed
  const blundered = new Array<boolean>(games).fill(false)
  let blunders = 0
  let gamesWithBlunder = 0
  for (const move of prepared.moves) {
    if (!move.blunder) continue
    blunders++
    if (!blundered[move.gameIndex]) {
      blundered[move.gameIndex] = true
      gamesWithBlunder++
    }
  }
  const mistakesOrWorse = prepared.moves.length
  return {
    games: { ...prepared.counts },
    results,
    blunders,
    mistakes: mistakesOrWorse - blunders,
    inaccuracies: prepared.inaccuracies,
    mistakesOrWorse,
    blundersPerGame: ratio(blunders, games),
    mistakesOrWorsePerGame: ratio(mistakesOrWorse, games),
    gamesWithBlunder,
    shareOfGamesWithBlunder: ratio(gamesWithBlunder, games),
  }
}

/** A row while it is being counted. */
interface Tally {
  key: string
  label: string
  count: number
  blunders: number
}

function add(tally: Tally, move: UserMove): void {
  tally.count++
  if (move.blunder) tally.blunders++
}

function toRow(tally: Tally, total: number): BreakdownRow {
  return {
    key: tally.key,
    label: tally.label,
    count: tally.count,
    blunders: tally.blunders,
    mistakes: tally.count - tally.blunders,
    share: ratio(tally.count, total),
  }
}

function totals(moves: readonly UserMove[]): { total: number; blunders: number; mistakes: number } {
  let blunders = 0
  for (const move of moves) if (move.blunder) blunders++
  return { total: moves.length, blunders, mistakes: moves.length - blunders }
}

/**
 * Splits the moves over fixed rows. `pick` gives the index of a move's row,
 * or -1 for the "Unknown" row, which comes last and only when it has moves.
 */
function fixedBreakdown(
  moves: readonly UserMove[],
  rows: readonly { key: string; label: string }[],
  pick: (move: UserMove) => number,
): Breakdown {
  const tallies: Tally[] = rows.map((row) => ({ key: row.key, label: row.label, count: 0, blunders: 0 }))
  const unknown: Tally = { key: UNKNOWN_KEY, label: UNKNOWN_LABEL, count: 0, blunders: 0 }
  for (const move of moves) {
    const index = pick(move)
    add(index >= 0 && index < tallies.length ? tallies[index] : unknown, move)
  }
  if (unknown.count > 0) tallies.push(unknown)
  const sum = totals(moves)
  return { rows: tallies.map((tally) => toRow(tally, sum.total)), ...sum }
}

/**
 * The rows of `LABEL_ROWS` a move with these labels counts under: one index
 * per known label, or the index of "Other" when it has none.
 */
export function labelTallyIndexes(labels: readonly string[]): number[] {
  const known = knownLabels(labels)
  if (known.length === 0) return [MISTAKE_LABELS.length]
  const indexes: number[] = []
  for (const label of known) {
    const index = MISTAKE_LABELS.indexOf(label)
    // A label repeated on one move counts once.
    if (!indexes.includes(index)) indexes.push(index)
  }
  return indexes
}

/** Key and label of each label row, in the order of `labelTallyIndexes`. */
export const LABEL_ROWS: readonly { key: string; label: string }[] = [
  ...MISTAKE_LABELS.map((label) => ({ key: label as string, label: MISTAKE_LABEL_NAMES[label] })),
  { key: OTHER_KEY, label: OTHER_LABEL },
]

/**
 * The order of label rows: most frequent first, then most blunders, then
 * the order of `MISTAKE_LABELS`. "Other" is always last.
 */
export function compareLabelRows(
  a: { key: string; count: number; blunders: number; order: number },
  b: { key: string; count: number; blunders: number; order: number },
): number {
  if ((a.key === OTHER_KEY) !== (b.key === OTHER_KEY)) return a.key === OTHER_KEY ? 1 : -1
  return b.count - a.count || b.blunders - a.blunders || a.order - b.order
}

/**
 * Blunders and mistakes per kind of mistake. A move with several labels
 * counts under each of them, and a move without a label this version of the
 * app knows counts under "Other". Most frequent first, "Other" always last,
 * and labels that do not occur are left out. `total` is the number of moves
 * counted, which the rows can exceed, and `share` is a row's part of it.
 */
export function byLabel(source: StatsSource): Breakdown {
  return byLabelOf(prepare(source))
}

/** See `byLabel`. */
export function byLabelOf(prepared: Prepared): Breakdown {
  const tallies = LABEL_ROWS.map((row, order) => ({ ...row, count: 0, blunders: 0, order }))
  for (const move of prepared.moves) {
    for (const index of labelTallyIndexes(move.mistake.labels)) add(tallies[index], move)
  }
  const sum = totals(prepared.moves)
  const rows = tallies
    .filter((tally) => tally.count > 0)
    .sort(compareLabelRows)
    .map((tally) => toRow(tally, sum.total))
  return { rows, ...sum }
}

/**
 * Blunders and mistakes per game phase: opening, middlegame and endgame,
 * always in that order, also when a phase has none. Records without a phase
 * count under "Unknown", which comes last and only when it is not empty.
 */
export function byPhase(source: StatsSource): Breakdown {
  return byPhaseOf(prepare(source))
}

/** See `byPhase`. */
export function byPhaseOf(prepared: Prepared): Breakdown {
  const rows = PHASES.map((phase) => ({ key: phase as string, label: PHASE_NAMES[phase] }))
  return fixedBreakdown(prepared.moves, rows, (move) => (move.mistake.phase ? PHASES.indexOf(move.mistake.phase) : -1))
}

/** The move number of a ply: 1 for plies 0 and 1, 2 for plies 2 and 3. */
export function moveNumber(ply: number): number {
  return Math.floor(ply / 2) + 1
}

/**
 * Blunders and mistakes per stretch of the game: moves 1 to 10, 11 to 20,
 * 21 to 30, and 31 and later, always all four. The move number is
 * `floor(ply / 2) + 1`, so plies 18 and 19 are move 10 and ply 20 is move 11.
 */
export function byMoveNumber(source: StatsSource): Breakdown {
  return byMoveNumberOf(prepare(source))
}

/** See `byMoveNumber`. */
export function byMoveNumberOf(prepared: Prepared): Breakdown {
  const last = MOVE_NUMBER_BUCKETS.length - 1
  return fixedBreakdown(prepared.moves, MOVE_NUMBER_BUCKETS, (move) => {
    const number = moveNumber(move.mistake.ply)
    if (!Number.isFinite(number)) return -1
    // Every bucket but the last is 10 moves wide.
    return Math.min(last, Math.max(0, Math.floor((number - 1) / 10)))
  })
}

/** The clock bucket of a move, or `undefined` when its clock is not known. */
export function clockKey(clockSeconds: number | undefined): ClockKey | undefined {
  if (typeof clockSeconds !== 'number' || !Number.isFinite(clockSeconds)) return undefined
  if (clockSeconds < LOW_CLOCK_SECONDS) return 'under-30s'
  return clockSeconds > AMPLE_CLOCK_SECONDS ? 'over-2m' : '30s-to-2m'
}

/**
 * Blunders and mistakes by the time the user had left after the move: under
 * 30 seconds, 30 seconds to 2 minutes (both ends included), and more than 2
 * minutes, always all three. Moves without a clock count under "Unknown",
 * which comes last and only when it is not empty.
 */
export function byClock(source: StatsSource): Breakdown {
  return byClockOf(prepare(source))
}

/** See `byClock`. */
export function byClockOf(prepared: Prepared): Breakdown {
  const rows = CLOCK_KEYS.map((key) => ({ key: key as string, label: CLOCK_NAMES[key] }))
  return fixedBreakdown(prepared.moves, rows, (move) => {
    const key = clockKey(move.mistake.clockSeconds)
    return key ? CLOCK_KEYS.indexOf(key) : -1
  })
}

/**
 * Games, blunders and mistakes per Lichess speed, with the rates per game.
 * Only speeds with at least one analysed game get a row: the Lichess speeds
 * fastest first, then any other stored speed in alphabetical order, then
 * "Unknown" for games without a speed. The key of a speed row is the stored
 * speed after `SPEED_KEY_PREFIX`, and the key of the "Unknown" row is "unknown".
 */
export function bySpeed(source: StatsSource): SpeedBreakdown {
  return bySpeedOf(prepare(source))
}

/** See `bySpeed`. */
export function bySpeedOf(prepared: Prepared): SpeedBreakdown {
  interface SpeedTally extends Tally {
    speed?: string
    games: number
    /** Position among the rows: the Lichess order, then other speeds, then "Unknown". */
    rank: number
  }
  const bySpeedKey = new Map<string, SpeedTally>()
  let unknown: SpeedTally | undefined
  const tallyOfGame: SpeedTally[] = []
  for (const game of prepared.games) {
    let tally: SpeedTally | undefined
    if (game.speed === undefined || game.speed === '') {
      unknown ??= { key: UNKNOWN_KEY, label: UNKNOWN_LABEL, count: 0, blunders: 0, games: 0, rank: Infinity }
      tally = unknown
    } else {
      tally = bySpeedKey.get(game.speed)
      if (!tally) {
        const order = SPEED_ORDER.indexOf(game.speed)
        tally = {
          // Prefixed, so that no stored speed can share the key of the "Unknown" row.
          key: `${SPEED_KEY_PREFIX}${game.speed}`,
          speed: game.speed,
          label: speedLabel(game.speed),
          count: 0,
          blunders: 0,
          games: 0,
          rank: order >= 0 ? order : SPEED_ORDER.length,
        }
        bySpeedKey.set(game.speed, tally)
      }
    }
    tally.games++
    tallyOfGame.push(tally)
  }
  for (const move of prepared.moves) add(tallyOfGame[move.gameIndex], move)

  const tallies = [...bySpeedKey.values()]
  if (unknown) tallies.push(unknown)
  tallies.sort((a, b) => (a.rank === b.rank ? (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) : a.rank < b.rank ? -1 : 1))
  const sum = totals(prepared.moves)
  const rows: SpeedRow[] = tallies.map((tally) => ({
    ...toRow(tally, sum.total),
    ...(tally.speed === undefined ? {} : { speed: tally.speed }),
    games: tally.games,
    blundersPerGame: ratio(tally.blunders, tally.games),
    mistakesOrWorsePerGame: ratio(tally.count, tally.games),
  }))
  return { rows, ...sum, games: prepared.games.length }
}
