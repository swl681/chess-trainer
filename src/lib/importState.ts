import { LATEST_GAP_TIME } from './importGaps'

/** A game that was still being played when an import looked. */
export interface OngoingGame {
  id: string
  /** When the game began, in milliseconds since the epoch. */
  createdAt: number
}

/**
 * What the imports for one Lichess username have covered. Every finished game
 * that began between `from` and `to` has been seen: it is stored, was left
 * out as a variant, or lies in an `ImportGap`. The games in
 * that time that were not finished yet are in `ongoing`.
 *
 * The stored games alone cannot say this: a run of variants leaves nothing
 * behind, and a game between two players of this app is stored for one only.
 */
export interface ImportState {
  /** Lowercased Lichess username. */
  user: string
  /** Start of the oldest game seen, in milliseconds since the epoch. */
  from: number
  /** Start of the newest game seen. */
  to: number
  /** Games between `from` and `to` to fetch once they are over. */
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

/** Lists of unfinished games as one: each game once, the newest first, and nothing that is no such game. */
export function joinOngoing(...lists: (readonly OngoingGame[])[]): OngoingGame[] {
  const byId = new Map<string, OngoingGame>()
  for (const game of lists.flat()) {
    if (typeof game?.id !== 'string' || !LICHESS_ID.test(game.id) || !isTime(game.createdAt)) continue
    byId.set(game.id, { id: game.id, createdAt: game.createdAt })
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_ONGOING)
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

/** The state of a player whose games were imported before states were kept. */
export function stateFromSpan(user: string, span: { oldest: number; newest: number }): ImportState {
  const { oldest, newest } = span
  return { user, from: oldest, to: newest, ongoing: [], recheckFrom: oldest }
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
