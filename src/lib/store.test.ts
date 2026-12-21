// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import type { StoredGame } from './game'
import { GameStore } from './store'

function game(id: string, playedAt: number, importedFor?: string): StoredGame {
  const stored: StoredGame = {
    id,
    source: 'lichess',
    white: { name: 'A' },
    black: { name: 'B' },
    result: '1-0',
    playedAt,
    moves: 'e4 e5',
  }
  if (importedFor) stored.importedFor = importedFor
  return stored
}

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

describe('GameStore', () => {
  it('stores games and lists them newest first', async () => {
    expect(await store.addGames([game('a', 100), game('c', 300), game('b', 200)])).toEqual({
      added: 3,
      duplicates: 0,
    })
    expect((await store.listGames()).map((g) => g.id)).toEqual(['c', 'b', 'a'])
    expect(await store.countGames()).toBe(3)
  })

  it('does not store a game twice or overwrite the first copy', async () => {
    await store.addGames([game('a', 100)])
    const again = { ...game('a', 100), moves: 'd4 d5' }

    expect(await store.addGames([again, game('b', 200), game('b', 200)])).toEqual({ added: 1, duplicates: 2 })
    expect(await store.countGames()).toBe(2)
    expect((await store.listGames()).find((g) => g.id === 'a')?.moves).toBe('e4 e5')
  })

  it('replaces a PGN copy with the Lichess copy of the same game, and not the reverse', async () => {
    const pgnCopy: StoredGame = { ...game('a', 100), source: 'pgn' }
    const lichessCopy: StoredGame = { ...game('a', 100, 'testuser'), clocks: [100, 90] }

    await store.addGames([pgnCopy])
    expect(await store.addGames([lichessCopy])).toEqual({ added: 0, duplicates: 1 })
    expect((await store.listGames())[0]).toEqual(lichessCopy)

    expect(await store.addGames([pgnCopy])).toEqual({ added: 0, duplicates: 1 })
    expect((await store.listGames())[0]).toEqual(lichessCopy)
  })

  it('lists only the newest games when given a limit', async () => {
    await store.addGames([game('a', 100), game('c', 300), game('b', 200)])
    expect((await store.listGames(2)).map((g) => g.id)).toEqual(['c', 'b'])
  })

  it('saves none of a batch when one game cannot be stored', async () => {
    const broken = { ...game('b', 200), playedAt: undefined } as unknown as StoredGame
    Object.defineProperty(broken, 'id', { value: undefined, enumerable: true })
    await expect(store.addGames([game('a', 100), broken])).rejects.toThrow()
    expect(await store.countGames()).toBe(0)
  })

  it('keeps games after the database is reopened', async () => {
    await store.addGames([game('a', 100)])
    store.close()
    const reopened = await GameStore.open()
    expect(await reopened.countGames()).toBe(1)
  })

  it('reports the time span of games imported for a username', async () => {
    await store.addGames([
      game('a', 100, 'testuser'),
      game('b', 500, 'testuser'),
      game('c', 300, 'testuser'),
      game('d', 900, 'someoneelse'),
      game('e', 50),
    ])
    expect(await store.importedRange('TestUser')).toEqual({ count: 3, newest: 500, oldest: 100 })
    expect(await store.importedRange('nobody')).toBeNull()
  })

  it('saves and reads settings', async () => {
    expect(await store.getSetting('username')).toBeUndefined()
    await store.setSetting('username', 'TestUser')
    await store.setSetting('username', 'Other')
    expect(await store.getSetting('username')).toBe('Other')
  })
})
