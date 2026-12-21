// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { lichessGame, ndjsonFetch } from './__fixtures__/lichess'
import type { ImportSummary } from './game'
import { importFromLichess, importFromPgn } from './importer'
import { GameStore } from './store'

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

const games = (count: number, firstTime = 1000) =>
  Array.from({ length: count }, (_, i) => lichessGame({ id: `game${String(i).padStart(4, '0')}`, createdAt: firstTime + i }))

describe('importFromLichess', () => {
  it('stores the games and reports what happened', async () => {
    const fetched = [...games(3), lichessGame({ id: 'variant1', variant: 'atomic' })]
    const summary = await importFromLichess({
      store,
      username: ' TestUser ',
      mode: 'latest',
      max: 500,
      fetchImpl: ndjsonFetch(fetched),
    })

    expect(summary).toEqual({ added: 3, duplicates: 0, skipped: 1, failed: 0 })
    expect(await store.countGames()).toBe(3)
    expect((await store.listGames())[0].userColor).toBe('white')
  })

  it('limits a first import and asks for no time window', async () => {
    const calls: string[] = []
    await importFromLichess({ store, username: 'TestUser', mode: 'latest', max: 500, fetchImpl: ndjsonFetch([], calls) })

    const params = new URL(calls[0]).searchParams
    expect(params.get('max')).toBe('500')
    expect(params.has('since')).toBe(false)
    expect(params.has('until')).toBe(false)
  })

  it('asks only for newer games on a repeated import', async () => {
    await importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl: ndjsonFetch(games(3)) })

    const calls: string[] = []
    const newer = [lichessGame({ id: 'newgame1', createdAt: 5000 })]
    const summary = await importFromLichess({
      store,
      username: 'testuser',
      mode: 'latest',
      max: 500,
      fetchImpl: ndjsonFetch(newer, calls),
    })

    const params = new URL(calls[0]).searchParams
    expect(params.get('since')).toBe('1003')
    expect(params.has('max')).toBe(false)
    expect(summary).toMatchObject({ added: 1, duplicates: 0 })
    expect(await store.countGames()).toBe(4)
  })

  it('asks for games before the oldest stored one when loading older games', async () => {
    await importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl: ndjsonFetch(games(3)) })

    const calls: string[] = []
    await importFromLichess({ store, username: 'TestUser', mode: 'older', max: 100, fetchImpl: ndjsonFetch([], calls) })

    const params = new URL(calls[0]).searchParams
    expect(params.get('until')).toBe('999')
    expect(params.get('max')).toBe('100')
    expect(params.has('since')).toBe(false)
  })

  it('counts games that are already stored as duplicates', async () => {
    await importFromPgn(store, '[Site "https://lichess.org/game0000"]\n\n1. e4 e5 *')
    const summary = await importFromLichess({
      store,
      username: 'TestUser',
      mode: 'latest',
      fetchImpl: ndjsonFetch(games(2)),
    })
    expect(summary).toMatchObject({ added: 1, duplicates: 1 })
  })

  it('saves in batches and reports progress', async () => {
    const progress: ImportSummary[] = []
    await importFromLichess({
      store,
      username: 'TestUser',
      mode: 'latest',
      fetchImpl: ndjsonFetch(games(120)),
      onProgress: (summary) => progress.push(summary),
    })
    expect(progress.map((summary) => summary.added)).toEqual([50, 100, 120])
  })

  it('keeps the games downloaded before a failure', async () => {
    const lines = games(60).map((game) => JSON.stringify(game) + '\n')
    const fetchImpl: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(lines.join('')))
          },
          pull(controller) {
            controller.error(new TypeError('connection lost'))
          },
        }),
      )

    await expect(importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl })).rejects.toMatchObject({
      kind: 'network',
    })
    expect(await store.countGames()).toBe(60)
  })

  it('stores nothing for an unknown user', async () => {
    const fetchImpl: typeof fetch = async () => new Response('', { status: 404 })
    await expect(importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl })).rejects.toMatchObject({
      kind: 'not-found',
    })
    expect(await store.countGames()).toBe(0)
  })
})

describe('importFromPgn', () => {
  const file = [
    '[White "TestUser"]\n[Black "Opponent"]\n[Date "2024.01.02"]\n\n1. e4 e5 1-0',
    '[White "Opponent"]\n[Black "TestUser"]\n[Date "2024.01.03"]\n\n1. d4 d5 0-1',
    '[Variant "Atomic"]\n\n1. e4 e5 *',
    '[Event "broken"]\n\n1. e4 Ke7 *',
  ].join('\n\n')

  it('stores the readable games and reports the rest', async () => {
    expect(await importFromPgn(store, file, 'testuser')).toEqual({ added: 2, duplicates: 0, skipped: 1, failed: 1 })
    expect((await store.listGames()).map((game) => game.userColor)).toEqual(['black', 'white'])
  })

  it('adds nothing when the same file is imported again', async () => {
    await importFromPgn(store, file)
    expect(await importFromPgn(store, file)).toEqual({ added: 0, duplicates: 2, skipped: 1, failed: 1 })
    expect(await store.countGames()).toBe(2)
  })
})
