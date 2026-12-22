import type { StoredGame } from '../game'
import type { GameStore } from '../store'
import { mistakeDetails, type Classifier } from './mistakeDetails'

/**
 * Version of the rules behind the stored labels, phases and clocks. Raise it
 * when the classifier's rules change, and every stored mistake is worked out
 * again on the next visit.
 */
export const DETAILS_VERSION = '1'

/** The setting that records which version the stored mistakes were made with. */
export const DETAILS_SETTING = 'mistakeDetailsVersion'

/** How many mistakes are read and saved at a time. */
const BATCH = 25

/** Lets the page handle input and other work before the next mistake. */
function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Brings stored mistakes up to date with the current classifier: recomputes
 * the labels, the game phase and the clock of every stored mistake from the
 * mistake record and its stored game. No engine is needed.
 *
 * It runs once: when it has gone through all mistakes it records
 * `DETAILS_VERSION` in the settings, and later calls return at once. A run
 * that is cut short (the page is closed) records nothing and starts over
 * next time, which is harmless because the result is the same.
 *
 * A mistake whose game is no longer stored is left as it is.
 *
 * Classifying a move takes tens of milliseconds, so the work is done one
 * move at a time with a pause after each, outside any database transaction,
 * and saved in small batches. The page stays usable meanwhile.
 *
 * Returns the number of mistakes rewritten.
 */
export async function backfillMistakeDetails(
  store: GameStore,
  classify?: Classifier,
  batch: number = BATCH,
): Promise<number> {
  if ((await store.getSetting(DETAILS_SETTING)) === DETAILS_VERSION) return 0
  let rewritten = 0
  let after: string | undefined
  for (;;) {
    const mistakes = await store.listMistakesAfter(after, batch)
    if (mistakes.length === 0) break
    after = mistakes[mistakes.length - 1].id

    const games = new Map<string, StoredGame | undefined>()
    const updates = []
    for (const mistake of mistakes) {
      if (!games.has(mistake.gameId)) games.set(mistake.gameId, await store.getGame(mistake.gameId))
      const game = games.get(mistake.gameId)
      if (!game) continue
      updates.push({ id: mistake.id, details: mistakeDetails(game, mistake, classify) })
      await pause()
    }
    rewritten += await store.saveMistakeDetails(updates)
  }
  await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
  return rewritten
}
