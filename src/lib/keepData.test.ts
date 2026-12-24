// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, expect, it, vi } from 'vitest'
import { storedGame } from './__fixtures__/engine'
import { keepData } from './keepData'
import { GameStore } from './store'

const DAY = 86_400_000
let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

it('asks only when there are games, and not again for a month', async () => {
  const persist = vi.fn(async () => false)
  await keepData(store, { persist }, 0)
  expect(persist).not.toHaveBeenCalled()

  await store.addGames([storedGame()])
  await keepData(store, { persist }, 0)
  await keepData(store, { persist }, 29 * DAY)
  expect(persist).toHaveBeenCalledTimes(1)
  await keepData(store, { persist }, 31 * DAY)
  expect(persist).toHaveBeenCalledTimes(2)
})

it('does not ask when the browser has agreed already', async () => {
  await store.addGames([storedGame()])
  const persist = vi.fn(async () => true)
  await keepData(store, { persist, persisted: async () => true })
  expect(persist).not.toHaveBeenCalled()
})

it('does nothing where the browser cannot be asked or refuses with an error', async () => {
  await store.addGames([storedGame()])
  await expect(keepData(store, undefined)).resolves.toBeUndefined()
  await expect(keepData(store, { persist: () => Promise.reject(new Error('no')) })).resolves.toBeUndefined()
})
