import { gamePhase } from '../classify'
import type { StoredGame } from '../game'
import type { FlaggedMove, GamePhase, MistakeLabel } from './types'

/**
 * Every label this version of the app knows. A stored mistake can carry a
 * label that is not in this list when a newer version of the app wrote it.
 */
export const MISTAKE_LABELS = Object.keys({
  'hung-piece': true,
  'missed-capture': true,
  'missed-threat': true,
  'missed-mate': true,
  'allowed-mate': true,
  'missed-fork': true,
  'missed-pin': true,
  'missed-skewer': true,
  'missed-discovered-attack': true,
} satisfies Record<MistakeLabel, true>) as MistakeLabel[]

const KNOWN_LABELS: ReadonlySet<string> = new Set(MISTAKE_LABELS)

/** The labels of a stored mistake that this version of the app knows. */
export function knownLabels(labels: readonly string[]): MistakeLabel[] {
  return labels.filter((label): label is MistakeLabel => KNOWN_LABELS.has(label))
}

/** Labels a flagged move. `classifyMistake` in the app, a stand-in in tests. */
export type Classifier = (flagged: FlaggedMove) => MistakeLabel[]

/** What is worked out about a flagged move beyond the engine's verdict. */
export interface MistakeDetails {
  /** What kind of mistake it was. Empty when no rule matched. */
  labels: MistakeLabel[]
  /** The phase of the game in which the move was played. */
  phase: GamePhase
  /** The mover's clock after the move, in seconds. Absent when the game has no clocks. */
  clockSeconds?: number
}

/**
 * Works out the labels, the game phase and the clock for one flagged move of
 * a game. Needs no engine: everything comes from the move and the stored game.
 *
 * - Labels come from the classifier. Without one, or when it throws on this
 *   move, the move gets no labels.
 * - The phase comes from the Lichess `division` when the game has one, and
 *   from the material on the board otherwise (see `gamePhase`).
 * - The clock is the mover's own time left after the move, from
 *   `StoredGame.clocks`, which has one entry per ply in centiseconds.
 */
export function mistakeDetails(
  game: Pick<StoredGame, 'division' | 'clocks'>,
  flagged: FlaggedMove,
  classify?: Classifier,
): MistakeDetails {
  let labels: MistakeLabel[] = []
  try {
    labels = classify?.(flagged) ?? []
  } catch {
    // A classifier that cannot cope with one position must not stop the rest.
  }

  let phase: GamePhase
  try {
    phase = gamePhase(flagged.ply, game.division, flagged.fenBefore)
  } catch {
    // The position could not be read: fall back to the move number.
    phase = gamePhase(flagged.ply, game.division)
  }

  const details: MistakeDetails = { labels, phase }
  const clock = game.clocks?.[flagged.ply]
  if (typeof clock === 'number' && Number.isFinite(clock)) details.clockSeconds = clock / 100
  return details
}

/**
 * Works out the details of several flagged moves of one game, giving the
 * page a turn whenever `pause` decides the work has run long enough (see
 * `createYielder`). Classifying a move takes tens of milliseconds, so doing
 * a whole game in one go would freeze the page.
 *
 * Returns `null` when the signal aborts before the work is finished.
 */
export async function mistakeDetailsForMoves<Move extends FlaggedMove>(
  game: Pick<StoredGame, 'division' | 'clocks'>,
  moves: Move[],
  options: { classify?: Classifier; pause: () => Promise<void>; signal?: AbortSignal },
): Promise<(Move & MistakeDetails)[] | null> {
  const result: (Move & MistakeDetails)[] = []
  for (const move of moves) {
    await options.pause()
    if (options.signal?.aborted) return null
    result.push({ ...move, ...mistakeDetails(game, move, options.classify) })
  }
  return options.signal?.aborted ? null : result
}
