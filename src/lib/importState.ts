import { LATEST_GAP_TIME } from './importGaps'
import { EARLIEST_GAME } from './lichess'

/** A game that was still being played when an import looked. */
export interface OngoingGame {
  id: string
  /** When the game began, in milliseconds since the epoch. */
  createdAt: number
  /**
   * Set when Lichess left the game out of an answer that should have had it.
   * It is forgotten when that happens again.
   */
  missed?: boolean
}

/**
 * What the imports for one Lichess username have covered. Every finished game
 * that began between `from` and `to` has been seen: it is stored, was left
 * out as a variant, or lies in an `ImportGap`. The games that were not
 * finished yet are in `ongoing`, also those that began before `from`.
 *
 * The stored games alone cannot say this: a run of variants leaves nothing
 * behind, a game between two players of this app is stored for one only, and
 * a game that was remembered can be stored from long before `from`.
 */
export interface ImportState {
  /** Lowercased Lichess username. */
  user: string
  /** Start of the oldest game seen, in milliseconds since the epoch. */
  from: number
  /** Start of the newest game seen. */
  to: number
  /** Games that began before `to`, to fetch once they are over. */
  ongoing: OngoingGame[]
  /**
   * Set when games were imported before unfinished games were remembered, so
   * that correspondence games can be missing: the start of the oldest of those
   * games. Absent once Lichess was asked for them.
   */
  recheckFrom?: number
}

/** The most players whose imports are remembered. */
export const MAX_STATES = 200

/** The most unfinished games remembered for one player. */
export const MAX_ONGOING = 2000

const USER = /^[a-z0-9][a-z0-9_-]{1,29}$/
const LICHESS_ID = /^[A-Za-z0-9]{8}$/

const isTime = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LATEST_GAP_TIME

function readState(value: unknown): ImportState | null {
  if (typeof value !== 'object' || value === null) return null
  const { user, from, to, ongoing, recheckFrom } = value as Partial<ImportState>
  if (typeof user !== 'string' || !USER.test(user) || !isTime(from) || !isTime(to) || from > to) return null
  const state: ImportState = { user, from, to, ongoing: joinOngoing(Array.isArray(ongoing) ? ongoing : []) }
  if (isTime(recheckFrom)) state.recheckFrom = recheckFrom
  return state
}

/**
 * Lists of unfinished games as one: each game once, the newest first, and
 * nothing that is no such game. A game counts as missed only when it does in
 * every list that has it.
 */
export function joinOngoing(...lists: (readonly OngoingGame[])[]): OngoingGame[] {
  const byId = new Map<string, OngoingGame>()
  for (const game of lists.flat()) {
    if (typeof game?.id !== 'string' || !LICHESS_ID.test(game.id) || !isTime(game.createdAt)) continue
    const { id, createdAt } = game
    const missed = game.missed === true && byId.get(id)?.missed !== false
    byId.set(id, { id, createdAt, missed })
  }
  return [...byId.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_ONGOING)
    .map(({ id, createdAt, missed }) => (missed ? { id, createdAt, missed } : { id, createdAt }))
}

/** The states of a list that make sense, one for each player. */
export function tidyStates(states: readonly unknown[]): ImportState[] {
  const byUser = new Map<string, ImportState>()
  for (const value of states) {
    const state = readState(value)
    if (state) byUser.set(state.user, state)
  }
  return [...byUser.values()].slice(-MAX_STATES)
}

/** What the stored games of a player say about the time their imports covered. */
export interface StoredSpan {
  /**
   * Start of the oldest game that Lichess can have. Correspondence games do
   * not count: one can be stored from long before the time covered.
   */
  oldest?: number
  /** Start of the newest game that did not begin in the future. */
  newest?: number
}

/** The span with one more game. */
export function withGame(span: StoredSpan, game: { playedAt: number; speed?: string }, now: number): StoredSpan {
  const { playedAt, speed } = game
  if (playedAt < EARLIEST_GAME || playedAt > now) return span
  return {
    oldest: speed === 'correspondence' ? span.oldest : Math.min(span.oldest ?? Infinity, playedAt),
    newest: Math.max(span.newest ?? -Infinity, playedAt),
  }
}

/** How far the clock of this device can be behind that of Lichess. */
const CLOCK_ERROR_MS = 24 * 60 * 60 * 1000

/**
 * What the imports of a player have covered, from what was saved and what is
 * stored. The stored games stand in where nothing was saved, which is so for
 * games imported before states were kept, and where the saved time cannot be
 * true: before Lichess began, or after `now`. Trusting such a time would keep
 * the games around it from ever being asked for. A time that is at most a
 * day ahead comes from a clock that is behind, and is cut off at `now`.
 * Null when nothing is known.
 */
export function settleState(
  user: string,
  saved: ImportState | undefined,
  stored: StoredSpan,
  now: number,
): ImportState | null {
  const from = saved && saved.from >= EARLIEST_GAME ? saved.from : stored.oldest
  const to = saved && saved.to <= now + CLOCK_ERROR_MS ? Math.min(saved.to, now) : stored.newest
  if (from === undefined || to === undefined || from > to) return null
  return saved ? { ...saved, from, to } : { user, from, to, ongoing: [], recheckFrom: from }
}

/**
 * The state after the games of two devices were put together. It spans both,
 * so the caller has to note an `ImportGap` for the time between them.
 */
export function mergeStates(a: ImportState, b: ImportState): ImportState {
  const merged: ImportState = {
    user: a.user,
    from: Math.min(a.from, b.from),
    to: Math.max(a.to, b.to),
    ongoing: joinOngoing(a.ongoing, b.ongoing),
  }
  const rechecks = [a.recheckFrom, b.recheckFrom].filter((time) => time !== undefined)
  if (rechecks.length > 0) merged.recheckFrom = Math.min(...rechecks)
  return merged
}
