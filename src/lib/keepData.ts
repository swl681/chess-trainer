import type { GameStore } from './store'

/** The setting that holds when the browser was last asked, in milliseconds since the epoch. */
export const ASKED_SETTING = 'persistAsked'

/**
 * Some browsers show a question, so it is not asked again for a month. Others
 * decide by themselves and may say yes later, so it is asked more than once.
 */
const ASK_AGAIN_MS = 30 * 86_400_000

/** The part of `navigator.storage` that is used here. */
export type PersistentStorage = Partial<Pick<StorageManager, 'persist' | 'persisted'>>

/**
 * Asks the browser not to delete the app's data when space runs low or the
 * app was not used for a while. Does nothing without stored games, when the
 * browser cannot be asked, when it has agreed already, or when it was asked
 * less than a month ago. Never throws: the app works the same without it.
 */
export async function keepData(
  store: GameStore,
  storage: PersistentStorage | undefined = globalThis.navigator?.storage,
  now: number = Date.now(),
): Promise<void> {
  try {
    if (!storage?.persist || (await store.countGames()) === 0) return
    if (await storage.persisted?.()) return
    const asked = Number((await store.getSetting(ASKED_SETTING)) ?? Number.NaN)
    if (now - asked < ASK_AGAIN_MS) return
    await store.setSetting(ASKED_SETTING, String(now))
    await storage.persist()
  } catch {
    // Not being able to ask changes nothing for the user.
  }
}
