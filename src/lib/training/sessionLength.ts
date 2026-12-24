import type { GameStore } from '../store'
import { loadDueCards, planSession, type DrillLoader } from './session'

/** Stands in for the drill of a card. To count, `planSession` looks at the labels of a drill and at nothing else. */
const COUNTED = { drill: { labels: [] }, game: {} } as unknown as Awaited<ReturnType<DrillLoader>>

/**
 * How many drills a session started now would have. That is less than the
 * number of due cards: a session takes few drills from one game and few new
 * ones. No drill is built for it, so it costs next to nothing.
 */
export async function sessionLength(store: GameStore, now: number): Promise<number> {
  return (await planSession(await loadDueCards(store, now), now, async () => COUNTED)).length
}
