// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { lichessGame, lichessServer, ndjsonFetch } from './__fixtures__/lichess'
import type { ImportSummary } from './game'
import { importFromLichess, importFromPgn } from './importer'
import { toStoredGame } from './lichess'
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
    expect(params.get('sort')).toBe('dateAsc')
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

  it('replaces a PGN upload of a game with the fuller copy from Lichess', async () => {
    await importFromPgn(store, '[Site "https://lichess.org/game0000"]\n\n1. e4 e5 *')
    expect(await store.importedRange('TestUser')).toBeNull()

    const fetched = [lichessGame({ id: 'game0000', createdAt: 1000, clocks: [60000, 59000] }), ...games(1, 2000)]
    fetched[1].id = 'game0001'
    const summary = await importFromLichess({
      store,
      username: 'TestUser',
      mode: 'latest',
      fetchImpl: ndjsonFetch(fetched),
    })

    expect(summary).toMatchObject({ added: 1, duplicates: 1 })
    const upgraded = (await store.listGames()).find((game) => game.id === 'game0000')
    expect(upgraded).toMatchObject({ source: 'lichess', importedFor: 'testuser', clocks: [60000, 59000] })
    expect(await store.importedRange('TestUser')).toEqual({ count: 2, oldest: 1000, newest: 2000 })
  })

  describe('against a server that applies the time window', () => {
    const ids = async () => (await store.listGames()).map((game) => game.id).sort()
    const run = (account: ReturnType<typeof games>, mode: 'latest' | 'older', breakAfter?: number, max = 500) =>
      importFromLichess({ store, username: 'TestUser', mode, max, fetchImpl: lichessServer(account, [], breakAfter) })

    it('fetches the newest games first, then older ones on request, without gaps', async () => {
      const account = games(40)
      await run(account, 'latest', undefined, 10)
      expect(await ids()).toEqual(account.slice(30).map((game) => game.id))

      await run(account, 'older', undefined, 10)
      expect(await ids()).toEqual(account.slice(20).map((game) => game.id))

      await run(account, 'older')
      expect(await ids()).toEqual(account.map((game) => game.id))
    })

    it('picks up where it stopped when catching up on new games is interrupted', async () => {
      const account = games(40)
      await run(account.slice(0, 10), 'latest')

      await expect(run(account, 'latest', 5)).rejects.toMatchObject({ kind: 'network' })
      expect(await ids()).toEqual(account.slice(0, 15).map((game) => game.id))

      expect(await run(account, 'latest')).toMatchObject({ added: 25, duplicates: 0 })
      expect(await ids()).toEqual(account.map((game) => game.id))
    })

    it('picks up where it stopped when a first import is interrupted', async () => {
      const account = games(40)
      await expect(run(account, 'latest', 5)).rejects.toMatchObject({ kind: 'network' })
      expect(await ids()).toEqual(account.slice(35).map((game) => game.id))

      await run(account, 'older')
      expect(await ids()).toEqual(account.map((game) => game.id))
    })

    it('picks up where it stopped when loading older games is interrupted', async () => {
      const account = games(40)
      await run(account, 'latest', undefined, 10)
      await expect(run(account, 'older', 5)).rejects.toMatchObject({ kind: 'network' })
      expect(await ids()).toEqual(account.slice(25).map((game) => game.id))

      await run(account, 'older')
      expect(await ids()).toEqual(account.map((game) => game.id))
    })
  })

  describe('with a gap between two spans', () => {
    // This device has the oldest 10 games, the restored backup the newest 10 of the first 200.
    const account = games(205)
    const GAP = { user: 'testuser', since: 1010, until: 1189 }
    const stored = () => store.countGames()
    const gaps = () => store.listImportGaps('testuser')

    beforeEach(async () => {
      await importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl: ndjsonFetch(account.slice(0, 10)) })
      await store.restore({
        exportedAt: 1,
        settings: {},
        games: account.slice(190, 200).map((raw) => ({ game: toStoredGame(raw, 'TestUser')!, mistakes: [], cards: [] })),
      })
      expect(await gaps()).toEqual([GAP])
    })

    /** Answers the requests for a gap with `gapFetch` and all others like Lichess. */
    const run = (gapFetch: typeof fetch, options: { max?: number; signal?: AbortSignal; calls?: string[] } = {}) => {
      const server = lichessServer(account)
      return importFromLichess({
        store,
        username: 'TestUser',
        mode: 'latest',
        max: options.max,
        signal: options.signal,
        fetchImpl: (input, init) => {
          options.calls?.push(String(input))
          return (new URL(String(input)).searchParams.has('until') ? gapFetch : server)(input, init)
        },
      })
    }

    it('fetches the new games first, then the gap, and forgets it', async () => {
      const calls: string[] = []
      expect(await run(lichessServer(account), { calls })).toEqual({ added: 185, duplicates: 0, skipped: 0, failed: 0 })
      expect(calls.map((call) => new URL(call).searchParams.get('since'))).toEqual(['1200', '1010'])
      expect(await stored()).toBe(205)
      expect(await gaps()).toEqual([])
    })

    it('respects the chosen limit and goes on from there', async () => {
      // 5 of the 60 are new games.
      expect(await run(lichessServer(account), { max: 60 })).toMatchObject({ added: 60, gapLeft: 'more' })
      expect(await gaps()).toEqual([{ ...GAP, since: 1065 }])
      expect(await run(lichessServer(account), { max: 100 })).toMatchObject({ added: 100, duplicates: 0, gapLeft: 'more' })
      const last = await run(lichessServer(account), { max: 100 })
      expect(last).toEqual({ added: 25, duplicates: 0, skipped: 0, failed: 0 })
      expect(await gaps()).toEqual([])
      expect(await stored()).toBe(205)
    })

    it('goes on after a failure where it stopped, and the import itself succeeds', async () => {
      expect(await run(lichessServer(account, [], 70))).toMatchObject({ added: 75, gapLeft: 'failed' })
      expect(await gaps()).toEqual([{ ...GAP, since: 1080 }])
      expect(await run(lichessServer(account))).toMatchObject({ added: 110, duplicates: 0 })
      expect(await stored()).toBe(205)
    })

    it('goes on after a cancel where it stopped', async () => {
      const controller = new AbortController()
      const cancelled: typeof fetch = async () => {
        let sent = 0
        return new Response(
          new ReadableStream({
            pull(stream) {
              if (sent < 60) stream.enqueue(new TextEncoder().encode(JSON.stringify(account[10 + sent++]) + '\n'))
              else {
                controller.abort()
                stream.error(new DOMException('Aborted', 'AbortError'))
              }
            },
          }),
        )
      }
      await expect(run(cancelled, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
      expect(await gaps()).toEqual([{ ...GAP, since: 1070 }])
    })

    it.each([429, 500, 502, 404])('keeps the gap for later on HTTP %i, with the new games stored', async (status) => {
      expect(await run(async () => new Response('', { status }))).toMatchObject({ added: 5, gapLeft: 'failed' })
      expect(await gaps()).toEqual([GAP])
    })

    it('keeps the gap for later without a connection', async () => {
      const offline = () => Promise.reject(new TypeError('offline'))
      expect(await run(offline)).toMatchObject({ added: 5, gapLeft: 'failed' })
      expect(await gaps()).toEqual([GAP])
    })

    it('drops a gap that Lichess calls invalid', async () => {
      const summary = await run(async () => new Response('', { status: 400 }))
      expect(summary).toEqual({ added: 5, duplicates: 0, skipped: 0, failed: 0 })
      expect(await gaps()).toEqual([])
    })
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
    expect(await importFromPgn(store, file)).toEqual({ added: 0, duplicates: 2, skipped: 1, failed: 1, sideUnknown: 2 })
    expect(await store.countGames()).toBe(2)
  })

  it('says for how many games the side is not known, and sets it when the name is right', async () => {
    const more = `${file}\n\n[White "Alice"]\n[Black "Bob"]\n\n1. c4 c5 *`
    expect(await importFromPgn(store, more, 'Typo')).toMatchObject({ added: 3, sideUnknown: 3 })
    expect(await importFromPgn(store, more, 'testuser')).toEqual({
      added: 0,
      duplicates: 3,
      skipped: 1,
      failed: 1,
      sidesSet: 2,
      sideUnknown: 1,
    })
    expect((await store.listGames()).map((game) => game.userColor)).toEqual(['black', 'white', undefined])
  })
})
