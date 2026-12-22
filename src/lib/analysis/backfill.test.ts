// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { openDB } from 'idb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeEngine, scholarsMateScript, storedGame } from '../__fixtures__/engine'
import { classifyMistake } from '../classify'
import type { StoredGame } from '../game'
import { GameStore } from '../store'
import { analyseGame } from './analyseGame'
import { backfillMistakeDetails, DETAILS_SETTING, DETAILS_VERSION } from './backfill'
import type { FlaggedMove } from './types'

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

/** Stores a game with its mistakes the way the app did before labels and phases existed. */
async function storeOldStyle(game: StoredGame): Promise<void> {
  await store.addGames([game])
  const { analysis, mistakes } = await analyseGame(game, { getEngine: () => fakeEngine(scholarsMateScript) })
  await store.saveAnalysis(
    analysis,
    game.playedAt,
    mistakes.map((flagged) => ({ ...flagged, labels: [] })),
  )
}

describe('backfillMistakeDetails', () => {
  it('works out labels, phase and clock for stored mistakes without the engine', async () => {
    await storeOldStyle(storedGame({ id: 'plain', playedAt: 100 }))
    await storeOldStyle(
      storedGame({
        id: 'lichess',
        playedAt: 200,
        clocks: [6000, 6000, 5900, 5800, 5700, 5432, 5600],
        division: { middle: 4 },
      }),
    )
    const before = await store.listGameMistakes('plain')
    expect(before[0]).toMatchObject({ labels: [] })
    expect(before[0]).not.toHaveProperty('phase')

    expect(await backfillMistakeDetails(store, classifyMistake)).toBe(2)

    const [plain] = await store.listGameMistakes('plain')
    // Everything else on the record is as it was.
    expect(plain).toEqual({ ...before[0], labels: ['allowed-mate', 'missed-threat'], phase: 'opening' })
    expect(plain).not.toHaveProperty('clockSeconds')
    expect((await store.listGameMistakes('lichess'))[0]).toMatchObject({
      id: 'lichess:5',
      labels: ['allowed-mate', 'missed-threat'],
      phase: 'middlegame',
      clockSeconds: 54.32,
    })
    expect(await store.getSetting(DETAILS_SETTING)).toBe(DETAILS_VERSION)
  })

  it('runs once', async () => {
    await storeOldStyle(storedGame())
    const classify = vi.fn(classifyMistake)

    expect(await backfillMistakeDetails(store, classify)).toBe(1)
    expect(await backfillMistakeDetails(store, classify)).toBe(0)
    expect(classify).toHaveBeenCalledTimes(1)

    // Also after the page is loaded again.
    store.close()
    store = await GameStore.open()
    expect(await backfillMistakeDetails(store, classify)).toBe(0)
    expect(classify).toHaveBeenCalledTimes(1)
  })

  it('records that it ran when there was nothing to do', async () => {
    expect(await backfillMistakeDetails(store, classifyMistake)).toBe(0)
    expect(await store.getSetting(DETAILS_SETTING)).toBe(DETAILS_VERSION)
  })

  it('runs again when the rules have a new version', async () => {
    await storeOldStyle(storedGame())
    await store.setSetting(DETAILS_SETTING, 'an older version')
    expect(await backfillMistakeDetails(store, classifyMistake)).toBe(1)
    expect((await store.listMistakes())[0].labels).toEqual(['allowed-mate', 'missed-threat'])
  })

  it('leaves a mistake alone when its game is gone', async () => {
    await storeOldStyle(storedGame({ id: 'kept', playedAt: 100 }))
    await storeOldStyle(storedGame({ id: 'gone', playedAt: 200 }))
    const orphan = (await store.listGameMistakes('gone'))[0]
    store.close()
    const raw = await openDB('chess-trainer')
    await raw.delete('games', 'gone')
    raw.close()
    store = await GameStore.open()
    const classify = vi.fn(classifyMistake)

    expect(await backfillMistakeDetails(store, classify)).toBe(1)
    expect(classify).toHaveBeenCalledTimes(1)
    expect(await store.listGameMistakes('gone')).toEqual([orphan])
    expect((await store.listGameMistakes('kept'))[0]).toMatchObject({ phase: 'opening' })
    // It still counts as done, so the orphan is not looked at on every visit.
    expect(await backfillMistakeDetails(store, classify)).toBe(0)
  })

  it('stores no labels for a move the classifier throws on, and still does the others', async () => {
    await storeOldStyle(storedGame({ id: 'a', playedAt: 100 }))
    await storeOldStyle(storedGame({ id: 'b', playedAt: 200 }))
    const classify = (flagged: FlaggedMove) => {
      if (flagged.fenBefore && classify.calls++ === 0) throw new Error('classifier bug')
      return classifyMistake(flagged)
    }
    classify.calls = 0

    expect(await backfillMistakeDetails(store, classify)).toBe(2)
    expect((await store.listGameMistakes('a'))[0]).toMatchObject({ labels: [], phase: 'opening' })
    expect((await store.listGameMistakes('b'))[0].labels).toEqual(['allowed-mate', 'missed-threat'])
  })

  it('goes through more mistakes than one batch holds', async () => {
    const game = storedGame({ id: 'long' })
    await store.addGames([game])
    const { analysis, mistakes } = await analyseGame(game, { getEngine: () => fakeEngine(scholarsMateScript) })
    // 23 copies of the one mistake, at different plies, in batches of 5.
    const many = Array.from({ length: 23 }, (_, ply) => ({ ...mistakes[0], ply, labels: [] }))
    await store.saveAnalysis(analysis, game.playedAt, many)
    const save = vi.spyOn(store, 'saveMistakeDetails')

    expect(await backfillMistakeDetails(store, () => ['hung-piece'], 5)).toBe(23)
    expect(save.mock.calls.map(([updates]) => updates.length)).toEqual([5, 5, 5, 5, 3])
    const stored = await store.listGameMistakes('long')
    expect(stored).toHaveLength(23)
    expect(stored.every((mistake) => mistake.phase === 'opening' && mistake.labels[0] === 'hung-piece')).toBe(true)
  })

  it('does not record that it ran when it is cut short', async () => {
    await storeOldStyle(storedGame())
    vi.spyOn(store, 'saveMistakeDetails').mockRejectedValueOnce(new Error('page closed'))

    await expect(backfillMistakeDetails(store, classifyMistake)).rejects.toThrow('page closed')
    expect(await store.getSetting(DETAILS_SETTING)).toBeUndefined()
    expect(await backfillMistakeDetails(store, classifyMistake)).toBe(1)
  })
})
