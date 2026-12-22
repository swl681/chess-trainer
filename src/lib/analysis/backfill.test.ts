// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeEngine, scholarsMateScript, storedGame } from '../__fixtures__/engine'
import { classifyMistake } from '../classify'
import type { StoredGame } from '../game'
import { GameStore } from '../store'
import { analyseGame } from './analyseGame'
import {
  backfillMistakeDetails,
  DETAILS_SETTING,
  DETAILS_VERSION,
  mistakeDetailsPending,
  PROGRESS_SETTING,
} from './backfill'
import type { FlaggedMove, MistakeLabel } from './types'

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Stores a game with its mistakes the way the app did before labels and phases existed. */
async function storeOldStyle(game: StoredGame, copies = 1): Promise<void> {
  await store.addGames([game])
  const { analysis, mistakes } = await analyseGame(game, { getEngine: () => fakeEngine(scholarsMateScript) })
  // More copies of the one mistake, at different plies, make a longer list.
  const many = Array.from({ length: copies }, (_, index) => ({ ...mistakes[0], ply: 5 + index, labels: [] }))
  await store.saveAnalysis(analysis, game.playedAt, many)
}

const cheap = (): MistakeLabel[] => ['hung-piece']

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
    expect(await mistakeDetailsPending(store)).toBe(true)

    expect(await backfillMistakeDetails(store, { classify: classifyMistake })).toEqual({ rewritten: 2, completed: true })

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
    expect(await store.getSetting(PROGRESS_SETTING)).toBeUndefined()
    expect(await mistakeDetailsPending(store)).toBe(false)
  })

  it('runs once', async () => {
    await storeOldStyle(storedGame())
    const classify = vi.fn(classifyMistake)

    expect((await backfillMistakeDetails(store, { classify })).rewritten).toBe(1)
    expect(await backfillMistakeDetails(store, { classify })).toEqual({ rewritten: 0, completed: true })
    expect(classify).toHaveBeenCalledTimes(1)

    // Also after the page is loaded again.
    store.close()
    store = await GameStore.open()
    expect(await backfillMistakeDetails(store, { classify })).toEqual({ rewritten: 0, completed: true })
    expect(classify).toHaveBeenCalledTimes(1)
  })

  it('records that it ran when there was nothing to do, and nothing is pending then', async () => {
    expect(await mistakeDetailsPending(store)).toBe(false)
    expect(await backfillMistakeDetails(store, { classify: cheap })).toEqual({ rewritten: 0, completed: true })
    expect(await store.getSetting(DETAILS_SETTING)).toBe(DETAILS_VERSION)
  })

  it('runs again when the rules have a new version', async () => {
    await storeOldStyle(storedGame())
    await store.setSetting(DETAILS_SETTING, 'an older version')
    expect(await mistakeDetailsPending(store)).toBe(true)
    expect((await backfillMistakeDetails(store, { classify: classifyMistake })).rewritten).toBe(1)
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

    expect(await backfillMistakeDetails(store, { classify })).toEqual({ rewritten: 1, completed: true })
    expect(classify).toHaveBeenCalledTimes(1)
    expect(await store.listGameMistakes('gone')).toEqual([orphan])
    expect((await store.listGameMistakes('kept'))[0]).toMatchObject({ phase: 'opening' })
    // It still counts as done, so the orphan is not looked at on every visit.
    expect((await backfillMistakeDetails(store, { classify })).rewritten).toBe(0)
  })

  it('stores no labels for a move the classifier throws on, and still does the others', async () => {
    await storeOldStyle(storedGame({ id: 'a', playedAt: 100 }))
    await storeOldStyle(storedGame({ id: 'b', playedAt: 200 }))
    let calls = 0
    const classify = (flagged: FlaggedMove) => {
      if (calls++ === 0) throw new Error('classifier bug')
      return classifyMistake(flagged)
    }

    expect((await backfillMistakeDetails(store, { classify })).rewritten).toBe(2)
    expect((await store.listGameMistakes('a'))[0]).toMatchObject({ labels: [], phase: 'opening' })
    expect((await store.listGameMistakes('b'))[0].labels).toEqual(['allowed-mate', 'missed-threat'])
  })

  it('goes through more mistakes than one batch holds and reports progress after each batch', async () => {
    await storeOldStyle(storedGame({ id: 'long' }), 23)
    const save = vi.spyOn(store, 'saveMistakeDetails')
    const progress: number[] = []

    const result = await backfillMistakeDetails(store, {
      classify: cheap,
      batch: 5,
      onProgress: (processed) => progress.push(processed),
    })
    expect(result).toEqual({ rewritten: 23, completed: true })
    expect(save.mock.calls.map(([updates]) => updates.length)).toEqual([5, 5, 5, 5, 3])
    expect(progress).toEqual([5, 10, 15, 20, 23])
    const stored = await store.listGameMistakes('long')
    expect(stored).toHaveLength(23)
    expect(stored.every((mistake) => mistake.phase === 'opening' && mistake.labels[0] === 'hung-piece')).toBe(true)
  })

  it('gives the page a turn by the pause function, once per mistake', async () => {
    await storeOldStyle(storedGame({ id: 'long' }), 7)
    const pause = vi.fn(async () => {})
    await backfillMistakeDetails(store, { classify: cheap, pause })
    expect(pause).toHaveBeenCalledTimes(7)
  })

  it('saves what it did when stopped, and the next run continues from there', async () => {
    await storeOldStyle(storedGame({ id: 'long' }), 12)
    const controller = new AbortController()
    const seen: number[] = []
    const classify = (flagged: FlaggedMove) => {
      seen.push(flagged.ply)
      // Stop while the eighth mistake is being worked on, in the second batch.
      if (seen.length === 8) controller.abort()
      return cheap()
    }

    const stopped = await backfillMistakeDetails(store, { classify, batch: 5, signal: controller.signal })
    expect(stopped).toEqual({ rewritten: 8, completed: false })
    // The place to continue from is recorded, completion is not.
    expect(await store.getSetting(DETAILS_SETTING)).toBeUndefined()
    expect(JSON.parse((await store.getSetting(PROGRESS_SETTING)) ?? '')).toEqual({
      version: DETAILS_VERSION,
      after: (await store.listMistakesAfter(undefined, 8))[7].id,
    })
    expect(await mistakeDetailsPending(store)).toBe(true)
    expect((await store.listGameMistakes('long')).filter((mistake) => mistake.phase).length).toBe(8)

    // Also after the page is loaded again, only the four that are left are done.
    store.close()
    store = await GameStore.open()
    const second = vi.fn(cheap)
    expect(await backfillMistakeDetails(store, { classify: second, batch: 5 })).toEqual({ rewritten: 4, completed: true })
    expect(second).toHaveBeenCalledTimes(4)
    expect((await store.listGameMistakes('long')).every((mistake) => mistake.phase === 'opening')).toBe(true)
    expect(await store.getSetting(DETAILS_SETTING)).toBe(DETAILS_VERSION)
    expect(await store.getSetting(PROGRESS_SETTING)).toBeUndefined()
  })

  it('does nothing when the signal is already aborted', async () => {
    await storeOldStyle(storedGame())
    const classify = vi.fn(cheap)
    const result = await backfillMistakeDetails(store, { classify, signal: AbortSignal.abort() })

    expect(result).toEqual({ rewritten: 0, completed: false })
    expect(classify).not.toHaveBeenCalled()
    expect(await store.getSetting(DETAILS_SETTING)).toBeUndefined()
  })

  it('ignores a resume point that belongs to other rules or cannot be read', async () => {
    await storeOldStyle(storedGame({ id: 'long' }), 4)
    const last = (await store.listMistakesAfter(undefined, 4))[3].id
    await store.setSetting(PROGRESS_SETTING, JSON.stringify({ version: 'an older version', after: last }))
    expect((await backfillMistakeDetails(store, { classify: cheap })).rewritten).toBe(4)

    await store.deleteSetting(DETAILS_SETTING)
    await store.setSetting(PROGRESS_SETTING, 'not json')
    expect((await backfillMistakeDetails(store, { classify: cheap })).rewritten).toBe(4)
  })

  it('does not record that it ran when saving fails', async () => {
    await storeOldStyle(storedGame())
    vi.spyOn(store, 'saveMistakeDetails').mockRejectedValueOnce(new Error('page closed'))

    await expect(backfillMistakeDetails(store, { classify: cheap })).rejects.toThrow('page closed')
    expect(await store.getSetting(DETAILS_SETTING)).toBeUndefined()
    expect((await backfillMistakeDetails(store, { classify: cheap })).rewritten).toBe(1)
  })

  it('does not put the details of an old move on a record that was replaced meanwhile', async () => {
    const game = storedGame({ id: 'raced' })
    await storeOldStyle(game)
    const [old] = await store.listGameMistakes('raced')

    // Right after the run has read the old record, the game is analysed again
    // and another move is stored under the same key.
    const fresh = {
      ...old,
      san: 'Qe7',
      uci: 'd8e7',
      fenAfter: 'another position',
      labels: ['missed-capture' as const],
      phase: 'middlegame' as const,
      clockSeconds: 99,
    }
    const read = store.listMistakesAfter.bind(store)
    vi.spyOn(store, 'listMistakesAfter').mockImplementationOnce(async (after, limit) => {
      const batch = await read(after, limit)
      await store.saveAnalysis({ ...(await store.getAnalysis('raced'))!, analysedAt: 2 }, game.playedAt, [fresh])
      return batch
    })
    const classify = vi.fn(classifyMistake)

    expect(await backfillMistakeDetails(store, { classify })).toEqual({ rewritten: 0, completed: true })
    // The old move was classified, but its result was thrown away.
    expect(classify).toHaveBeenCalledTimes(1)
    expect(classify.mock.calls[0][0]).toMatchObject({ san: 'Nf6' })
    expect(await store.listGameMistakes('raced')).toEqual([{ ...fresh, id: 'raced:5', gameId: 'raced', playedAt: game.playedAt }])
  })
})

describe('backfillMistakeDetails with the Web Locks API', () => {
  /** A lock manager that runs one holder at a time, like the browser's. */
  function fakeLocks() {
    let tail: Promise<unknown> = Promise.resolve()
    const names: string[] = []
    return {
      names,
      request<T>(name: string, options: { signal?: AbortSignal }, callback: () => Promise<T>): Promise<T> {
        names.push(name)
        const run = tail.then(() => {
          if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          return callback()
        })
        tail = run.catch(() => {})
        return run
      },
    }
  }

  it('lets only one of two runs do the work, and the other finds it done', async () => {
    const locks = fakeLocks()
    vi.stubGlobal('navigator', { locks })
    await storeOldStyle(storedGame({ id: 'long' }), 9)
    const classify = vi.fn(cheap)
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

    const results = await Promise.all([
      backfillMistakeDetails(store, { classify, pause, batch: 4 }),
      backfillMistakeDetails(store, { classify, pause, batch: 4 }),
    ])

    expect(results).toEqual([
      { rewritten: 9, completed: true },
      { rewritten: 0, completed: true },
    ])
    expect(classify).toHaveBeenCalledTimes(9)
    expect(new Set(locks.names)).toEqual(new Set(['chess-trainer-mistake-details']))
  })

  it('gives up quietly when stopped while waiting for another tab', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    await storeOldStyle(storedGame({ id: 'long' }), 6)
    const controller = new AbortController()
    const classify = vi.fn(cheap)
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

    const first = backfillMistakeDetails(store, { classify, pause })
    const second = backfillMistakeDetails(store, { classify, pause, signal: controller.signal })
    controller.abort()

    expect(await second).toEqual({ rewritten: 0, completed: false })
    expect(await first).toEqual({ rewritten: 6, completed: true })
    expect(classify).toHaveBeenCalledTimes(6)
  })

  it('runs unguarded where the API does not exist', async () => {
    vi.stubGlobal('navigator', {})
    await storeOldStyle(storedGame())
    expect(await backfillMistakeDetails(store, { classify: cheap })).toEqual({ rewritten: 1, completed: true })
  })
})
