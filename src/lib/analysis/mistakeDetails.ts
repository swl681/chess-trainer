import { gamePhase } from '../classify'
import type { StoredGame } from '../game'
import type { FlaggedMove, GamePhase, MistakeLabel } from './types'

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
