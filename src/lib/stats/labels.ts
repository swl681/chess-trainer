/**
 * All the text of the statistics: row labels and headline sentences. Kept
 * in one place so that the wording stays consistent.
 */
import type { GamePhase, MistakeLabel } from '../analysis/types'
import type { DrillKind } from '../training/types'

/** Key of the row for moves without a label this version of the app knows. */
export const OTHER_KEY = 'other'
/** Key of the row for records that lack the field a breakdown splits by. */
export const UNKNOWN_KEY = 'unknown'

export const OTHER_LABEL = 'Other'
export const UNKNOWN_LABEL = 'Unknown'

export const MISTAKE_LABEL_NAMES: Record<MistakeLabel, string> = {
  'hung-piece': 'Hung piece',
  'missed-capture': 'Missed capture',
  'missed-threat': 'Missed threat',
  'missed-mate': 'Missed mate',
  'allowed-mate': 'Allowed mate',
  'missed-fork': 'Missed fork',
  'missed-pin': 'Missed pin',
  'missed-skewer': 'Missed skewer',
  'missed-discovered-attack': 'Missed discovered attack',
}

/** The labels in the plural and in lower case, for use inside a sentence. */
export const MISTAKE_LABEL_PLURALS: Record<MistakeLabel, string> = {
  'hung-piece': 'hung pieces',
  'missed-capture': 'missed captures',
  'missed-threat': 'missed threats',
  'missed-mate': 'missed mates',
  'allowed-mate': 'allowed mates',
  'missed-fork': 'missed forks',
  'missed-pin': 'missed pins',
  'missed-skewer': 'missed skewers',
  'missed-discovered-attack': 'missed discovered attacks',
}

export const PHASE_NAMES: Record<GamePhase, string> = {
  opening: 'Opening',
  middlegame: 'Middlegame',
  endgame: 'Endgame',
}

/** The Lichess speeds, fastest first. */
export const SPEED_NAMES: Record<string, string> = {
  ultraBullet: 'Ultrabullet',
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  classical: 'Classical',
  correspondence: 'Correspondence',
}

/** The label of a speed. A speed this version does not know is shown as stored, with a capital. */
export function speedLabel(speed: string): string {
  return Object.hasOwn(SPEED_NAMES, speed) ? SPEED_NAMES[speed] : speed.charAt(0).toUpperCase() + speed.slice(1)
}

/** The move number buckets. `last` is absent for the open bucket at the end. */
export const MOVE_NUMBER_BUCKETS: readonly { key: string; label: string; first: number; last?: number }[] = [
  { key: 'moves-1-10', label: 'Moves 1 to 10', first: 1, last: 10 },
  { key: 'moves-11-20', label: 'Moves 11 to 20', first: 11, last: 20 },
  { key: 'moves-21-30', label: 'Moves 21 to 30', first: 21, last: 30 },
  { key: 'moves-31-plus', label: 'Move 31 and later', first: 31 },
]

export type ClockKey = 'under-30s' | '30s-to-2m' | 'over-2m'

export const CLOCK_KEYS: readonly ClockKey[] = ['under-30s', '30s-to-2m', 'over-2m']

export const CLOCK_NAMES: Record<ClockKey, string> = {
  'under-30s': 'Under 30 seconds left',
  '30s-to-2m': '30 seconds to 2 minutes left',
  'over-2m': 'More than 2 minutes left',
}

export const DRILL_KIND_NAMES: Record<DrillKind, string> = {
  'find-better-move': 'Find a better move',
  'spot-threat': 'Spot the threat',
  'safe-or-blunder': 'Safe or blunder',
}

/** The label of a trend group, for example "Games 11 to 20", or "Game 21" for a single game. */
export function gameRangeLabel(firstGame: number, lastGame: number): string {
  return firstGame === lastGame ? `Game ${firstGame}` : `Games ${firstGame} to ${lastGame}`
}

/**
 * A rate as shown in text: one decimal, for example "2.4". Halves round up,
 * so 0.05 is "0.1" and 0.15 is "0.2" whatever their binary representation.
 */
export function formatRate(value: number): string {
  return (Math.round(value * 10 + Number.EPSILON) / 10).toFixed(1)
}

/**
 * "Your most common type of mistake: missed captures, 12 of your 65 blunders
 * and mistakes." With two labels, which then share the count: "Your most
 * common types of mistake: missed mates and missed captures, 6 each of your
 * 20 blunders and mistakes."
 */
export function topLabelSentence(labels: readonly MistakeLabel[], count: number, total: number): string {
  if (labels.length > 1) {
    const names = `${MISTAKE_LABEL_PLURALS[labels[0]]} and ${MISTAKE_LABEL_PLURALS[labels[1]]}`
    return `Your most common types of mistake: ${names}, ${count} each of your ${total} blunders and mistakes.`
  }
  const name = MISTAKE_LABEL_PLURALS[labels[0]]
  return `Your most common type of mistake: ${name}, ${count} of your ${total} blunders and mistakes.`
}

/**
 * "35 of your 37 blunders came with more than 2 minutes on the clock. You
 * have time to check." Says so when some blunders have no clock.
 */
export function clockSentence(withTime: number, known: number, unknown: number): string {
  const scope = unknown > 0 ? ' with a recorded clock' : ''
  const finding = `${withTime} of your ${known} blunders${scope} came with more than 2 minutes on the clock.`
  return `${finding} You have time to check.`
}

/** "Blunders per game: 2.4 in your first 10 games, 1.6 in your latest 10." */
export function trendSentence(first: number, latest: number, groupSize: number): string {
  if (groupSize === 1) {
    return `Blunders per game: ${formatRate(first)} in your first game, ${formatRate(latest)} in your latest.`
  }
  const start = `${formatRate(first)} in your first ${groupSize} games`
  return `Blunders per game: ${start}, ${formatRate(latest)} in your latest ${groupSize}.`
}

/**
 * "1 blunder in your first 20 games, 3 in your latest 20." Used when the
 * two rates differ but would read the same with one decimal.
 */
export function trendCountsSentence(first: number, latest: number, groupSize: number): string {
  const blunders = first === 1 ? 'blunder' : 'blunders'
  if (groupSize === 1) return `${first} ${blunders} in your first game, ${latest} in your latest.`
  return `${first} ${blunders} in your first ${groupSize} games, ${latest} in your latest ${groupSize}.`
}

/** "Not enough games yet to show a trend: 12 of the 20 analysed games it needs." */
export function notEnoughGamesSentence(games: number, needed: number): string {
  return `Not enough games yet to show a trend: ${games} of the ${needed} analysed games it needs.`
}
