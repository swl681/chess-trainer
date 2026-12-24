// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { fakeEngine } from './__fixtures__/engine'
import { lichessGame, lichessServer } from './__fixtures__/lichess'
import { runAnalysisQueue } from './analysis/analysisQueue'
import { ANALYSIS_RULES } from './analysis/rules'
import { classifyMistake } from './classify'
import type { ImportSummary } from './game'
import {
  ANALYSIS_LOOKBACK_MAX,
  importFromLichess,
  importFromPgn,
  MAX_EXTRA_LOOKED,
  type LichessImportOptions,
} from './importer'
import { EARLIEST_GAME, toStoredGame, type LichessGame } from './lichess'
import { movesFromSan } from './position'
import { GameStore } from './store'
import { syncCards } from './training/cardSync'
import { scandinavian } from './training/drillFixtures'
import { review } from './training/scheduler'

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

/** A moment when Lichess existed. */
const T = 1_700_000_000_000

const games = (count: number, firstTime = T + 1000) =>
  Array.from({ length: count }, (_, i) => lichessGame({ id: `game${String(i).padStart(4, '0')}`, createdAt: firstTime + i }))

describe('importFromLichess', () => {
  it('stores the games and reports what happened', async () => {
    const fetched = [...games(3), lichessGame({ id: 'variant1', variant: 'atomic' })]
    const summary = await importFromLichess({
      store,
      username: ' TestUser ',
      mode: 'latest',
      max: 500,
      fetchImpl: lichessServer(fetched),
    })

    expect(summary).toEqual({ added: 3, duplicates: 0, skipped: 1, failed: 0, older: 'start' })
    expect(await store.countGames()).toBe(3)
    expect((await store.listGames())[0].userColor).toBe('white')
  })

  it('limits a first import and asks for no time window', async () => {
    const calls: string[] = []
    await importFromLichess({ store, username: 'TestUser', mode: 'latest', max: 500, fetchImpl: lichessServer([], calls) })

    const params = new URL(calls[1]).searchParams
    expect(params.get('max')).toBe('500')
    expect(params.has('since')).toBe(false)
    expect(params.has('until')).toBe(false)
  })

  it('asks only for newer games on a repeated import', async () => {
    await importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl: lichessServer(games(3)) })

    const calls: string[] = []
    const newer = [lichessGame({ id: 'newgame1', createdAt: T + 5000 })]
    const summary = await importFromLichess({
      store,
      username: 'testuser',
      mode: 'latest',
      max: 500,
      fetchImpl: lichessServer(newer, calls),
    })

    const params = new URL(calls[1]).searchParams
    expect(params.get('since')).toBe(String(T + 1003))
    expect(params.get('sort')).toBe('dateAsc')
    expect(params.has('max')).toBe(false)
    expect(summary).toMatchObject({ added: 1, duplicates: 0 })
    expect(await store.countGames()).toBe(4)
  })

  it('asks for games before the oldest stored one when loading older games', async () => {
    await importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl: lichessServer(games(3)) })

    const calls: string[] = []
    await importFromLichess({ store, username: 'TestUser', mode: 'older', max: 100, fetchImpl: lichessServer([], calls) })

    const params = new URL(calls[1]).searchParams
    expect(params.get('until')).toBe(String(T + 1000))
    expect(params.get('max')).toBe('100')
    expect(params.has('since')).toBe(false)
  })

  it('replaces a PGN upload of a game with the fuller copy from Lichess', async () => {
    await importFromPgn(store, '[Site "https://lichess.org/game0000"]\n\n1. e4 e5 *')
    expect(await store.importedRange('TestUser')).toBeNull()

    const fetched = [lichessGame({ id: 'game0000', createdAt: T + 1000, clocks: [60000, 59000] }), ...games(1, T + 2000)]
    fetched[1].id = 'game0001'
    const summary = await importFromLichess({
      store,
      username: 'TestUser',
      mode: 'latest',
      fetchImpl: lichessServer(fetched),
    })

    expect(summary).toMatchObject({ added: 1, duplicates: 0, updated: 1 })
    const upgraded = (await store.listGames()).find((game) => game.id === 'game0000')
    expect(upgraded).toMatchObject({ source: 'lichess', importedFor: 'testuser', clocks: [60000, 59000] })
    expect(await store.importedRange('TestUser')).toEqual({ count: 2, oldest: T + 1000, newest: T + 2000 })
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
    const GAP = { user: 'testuser', since: T + 1010, until: T + 1189 }
    const stored = () => store.countGames()
    const gaps = () => store.listImportGaps('testuser')

    beforeEach(async () => {
      await importFromLichess({ store, username: 'TestUser', mode: 'latest', fetchImpl: lichessServer(account.slice(0, 10)) })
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
          const params = new URL(String(input)).searchParams
          const isGap = params.has('until') && !params.has('perfType') && !params.has('analysed')
          return (isGap ? gapFetch : server)(input, init)
        },
      })
    }

    it('fetches the new games first, then the gap, and forgets it', async () => {
      const calls: string[] = []
      expect(await run(lichessServer(account), { calls })).toEqual({ added: 185, duplicates: 0, skipped: 0, failed: 0 })
      expect(calls.slice(1, 3).map((call) => new URL(call).searchParams.get('since'))).toEqual([String(T + 1200), String(T + 1010)])
      expect(await stored()).toBe(205)
      expect(await gaps()).toEqual([])
    })

    it('respects the chosen limit and goes on from there', async () => {
      // 5 of the 60 are new games.
      expect(await run(lichessServer(account), { max: 60 })).toMatchObject({ added: 60, gapLeft: 'more' })
      expect(await gaps()).toEqual([{ ...GAP, since: T + 1065 }])
      expect(await run(lichessServer(account), { max: 100 })).toMatchObject({ added: 100, duplicates: 0, gapLeft: 'more' })
      const last = await run(lichessServer(account), { max: 100 })
      expect(last).toEqual({ added: 25, duplicates: 0, skipped: 0, failed: 0 })
      expect(await gaps()).toEqual([])
      expect(await stored()).toBe(205)
    })

    it('goes on after a failure where it stopped, and the import itself succeeds', async () => {
      expect(await run(lichessServer(account, [], 70))).toMatchObject({ added: 75, gapLeft: 'failed' })
      expect(await gaps()).toEqual([{ ...GAP, since: T + 1080 }])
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
      expect(await gaps()).toEqual([{ ...GAP, since: T + 1070 }])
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
      fetchImpl: lichessServer(games(120)),
      onProgress: (summary) => progress.push(summary),
    })
    expect(progress.map((summary) => summary.added)).toEqual([50, 100, 120])
  })

  it('keeps the games downloaded before a failure', async () => {
    const lines = games(60).map((game) => JSON.stringify(game) + '\n')
    const broken = () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(lines.join('')))
        },
        pull(controller) {
          controller.error(new TypeError('connection lost'))
        },
      })
    const fetchImpl: typeof fetch = async (input) => new Response(String(input).includes('ongoing') ? '' : broken())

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

describe('importFromLichess over time', () => {
  const DAY = 24 * 60 * 60 * 1000
  const START = 1_700_000_000_000
  const played = (id: string, day: number, more: Partial<LichessGame> = {}) =>
    lichessGame({ id, createdAt: START + day * DAY, ...more })
  const many = (count: number, prefix: string, day: number, more: Partial<LichessGame> = {}) =>
    Array.from({ length: count }, (_, i) =>
      played(`${prefix}${String(i).padStart(8 - prefix.length, '0')}`, day, { createdAt: START + day * DAY + i, ...more }),
    )
  const EVALS = [{ eval: 20 }, { eval: 25 }, { eval: -10 }, { eval: 0 }, { eval: 10 }, { mate: 1, best: 'g7g6' }, { mate: 0 }]

  let account: LichessGame[]
  let calls: string[]
  beforeEach(() => {
    account = []
    calls = []
  })
  const run = (mode: 'latest' | 'older' | 'analysis' = 'latest', max?: number, more: Partial<LichessImportOptions> = {}) => {
    calls.length = 0
    return importFromLichess({ store, username: 'TestUser', mode, max, fetchImpl: lichessServer(account, calls), ...more })
  }
  const params = () => calls.map((call) => Object.fromEntries(new URL(call).searchParams))
  const has = async (id: string) => (await store.getGame(id)) !== undefined

  it('fetches a game that was being played once it is over, however long that takes', async () => {
    const slow = played('slowgame', 1, { status: 'started', speed: 'correspondence' })
    account.push(played('fast0001', 0), slow, played('fast0002', 2))
    expect(await run()).toEqual({ added: 2, duplicates: 0, skipped: 0, failed: 0, ongoing: 1, older: 'start' })

    account.push(played('fast0003', 100))
    expect(await run()).toEqual({ added: 1, duplicates: 0, skipped: 0, failed: 0, ongoing: 1 })
    expect(calls.some((call) => call.includes('_ids'))).toBe(false)

    slow.status = 'mate'
    account.push(played('fast0004', 200))
    expect(await run()).toEqual({ added: 2, duplicates: 0, skipped: 0, failed: 0 })
    expect(await has('slowgame')).toBe(true)

    // It is not asked for again.
    await run()
    expect(calls.some((call) => call.includes('_ids'))).toBe(false)
  })

  it('fetches a game from before the time covered once it is over, and leaves that time as it is', async () => {
    const slow = played('slowgame', 1, { status: 'started', speed: 'correspondence' })
    account.push(played('fast0001', 0), slow, played('fast0002', 2), played('fast0003', 3))
    expect(await run('latest', 1)).toMatchObject({ added: 1, ongoing: 1, older: 'more' })
    slow.status = 'mate'
    expect(await run()).toMatchObject({ added: 1 })
    expect(await has('slowgame')).toBe(true)
    expect(await store.importState('testuser')).toMatchObject({ from: START + 3 * DAY, ongoing: [] })
    // The games between it and the time covered are still found.
    expect(await run('older')).toMatchObject({ added: 2, duplicates: 1, older: 'start' })
  })

  it('forgets a running game only when it is missing in two imports, and never remembers a variant', async () => {
    const slow = played('slowgame', 1, { status: 'started' })
    account.push(played('fast0001', 0), slow, played('fast0002', 2), played('atomic01', 1, { status: 'started', variant: 'atomic' }))
    expect(await run()).toMatchObject({ ongoing: 1 })
    account.splice(1, 1)
    await run()
    expect((await store.importState('testuser'))?.ongoing).toEqual([{ id: 'slowgame', createdAt: slow.createdAt, missed: true }])
    await run()
    expect(calls.filter((call) => call.includes('_ids'))).toHaveLength(1)
    expect((await store.importState('testuser'))?.ongoing).toEqual([])
    await run()
    expect(calls.some((call) => call.includes('_ids'))).toBe(false)
  })

  it('still gets a game that was missing in one answer', async () => {
    const slow = played('slowgame', 1, { status: 'started' })
    account.push(played('fast0001', 0), slow, played('fast0002', 2))
    await run()
    slow.status = 'mate'
    const server = lichessServer(account)
    const empty: typeof fetch = async (input, init) => (String(input).includes('_ids') ? new Response('') : server(input, init))
    expect(await run('latest', undefined, { fetchImpl: empty })).toMatchObject({ added: 0 })
    expect(await run()).toMatchObject({ added: 1 })
  })

  it('starts counting anew when a missing game is seen being played', async () => {
    const slow = played('slowgame', 1, { status: 'started' })
    account.push(played('fast0001', 0), slow, played('fast0002', 2))
    await run()
    const [taken] = account.splice(1, 1)
    await run()
    account.push(taken)
    await run()
    expect((await store.importState('testuser'))?.ongoing).toEqual([{ id: 'slowgame', createdAt: slow.createdAt }])
  })

  it.each(['aborted', 'noStart'])('does not store a remembered game that ended as %s, nor ask for it again', async (status) => {
    const slow = played('slowgame', 1, { status: 'started' })
    account.push(played('fast0001', 0), slow, played('fast0002', 2))
    await run()
    slow.status = status
    expect(await run()).toEqual({ added: 0, duplicates: 0, skipped: 0, failed: 0 })
    expect(await has('slowgame')).toBe(false)
    expect((await store.importState('testuser'))?.ongoing).toEqual([])
  })

  it('asks for at most 300 ended games at a time', async () => {
    const slow = many(301, 's', 1, { status: 'started' })
    account.push(played('fast0001', 0), ...slow, played('fast0002', 2))
    expect(await run()).toMatchObject({ added: 2, ongoing: 301 })
    for (const game of slow) game.status = 'mate'
    expect(await run()).toEqual({ added: 301, duplicates: 0, skipped: 0, failed: 0 })
    expect(calls.filter((call) => call.includes('_ids'))).toHaveLength(2)
  })

  it('takes the first moment of Lichess for the start of the history, without asking for more', async () => {
    account.push(lichessGame({ id: 'first001', createdAt: EARLIEST_GAME }), lichessGame({ id: 'early002', createdAt: EARLIEST_GAME + 5 }))
    expect(await run()).toMatchObject({ added: 2, older: 'start' })
    expect(calls).toHaveLength(2)
    expect(await run('older')).toMatchObject({ added: 0, older: 'start' })
    expect(calls).toHaveLength(1)
    // The search for analyses asks from a day earlier than needed.
    account[1].analysis = EVALS
    expect(await run('analysis')).toMatchObject({ added: 0 })
    expect(params()[0].since).toBe(String(EARLIEST_GAME))
  })

  it.each([
    ['ends in the future', { from: START, to: Date.now() + 1000 * DAY }],
    ['begins before Lichess', { from: 0, to: START + 2 * DAY }],
  ])('recovers when what was saved about earlier imports %s', async (_what, span) => {
    account.push(...[0, 1, 2, 3].map((day) => played(`fast000${day}`, day)))
    await store.addGames([1, 2].map((i) => toStoredGame(account[i], 'TestUser')!))
    await store.saveImportState({ user: 'testuser', ongoing: [], ...span, from: span.from && START + DAY })
    expect(await run()).toMatchObject({ added: 1 })
    expect(await run('older')).toMatchObject({ added: 1, older: 'start' })
    expect(await store.countGames()).toBe(4)
  })

  it('keeps an ended game for the next import when it cannot be fetched now', async () => {
    const slow = played('slowgame', 1, { status: 'started' })
    account.push(played('fast0000', 0), slow, played('fast0001', 2))
    await run()
    slow.status = 'mate'
    account.push(played('fast0002', 3))
    const server = lichessServer(account)
    const limited: typeof fetch = async (input, init) =>
      String(input).includes('_ids') ? new Response('', { status: 429 }) : server(input, init)
    expect(await run('latest', undefined, { fetchImpl: limited })).toMatchObject({ added: 1, gapLeft: 'failed' })
    expect(await run()).toEqual({ added: 1, duplicates: 0, skipped: 0, failed: 0 })
  })

  it('looks once for correspondence games that an earlier version of the app missed', async () => {
    // It ended long after the last import, which the search of Lichess goes by.
    const slow = { ...played('slowgame', 1, { speed: 'correspondence' }), lastMoveAt: START + 90 * DAY }
    account.push(played('fast0001', 0), slow, played('fast0002', 2))
    await store.addGames([account[0], account[2]].map((raw) => toStoredGame(raw, 'TestUser')!))

    expect(await run()).toEqual({ added: 1, duplicates: 0, skipped: 0, failed: 0 })
    expect(params()).toContainEqual(expect.objectContaining({ perfType: 'correspondence' }))
    await run()
    expect(params().some((sent) => sent.perfType)).toBe(false)
  })

  it('does not ask for a new run of variants twice', async () => {
    account.push(played('fast0001', 0))
    await run()
    account.push(...many(60, 'v', 1, { variant: 'chess960' }))
    expect(await run()).toMatchObject({ added: 0, skipped: 60 })
    expect(await run()).toMatchObject({ added: 0, skipped: 0 })
  })

  it('counts the time during the import as open, so a game begun meanwhile is not lost', async () => {
    const now = Date.now()
    account.push(lichessGame({ id: 'before01', createdAt: now - DAY }))
    await run()
    // Two games begin during the next import, and only the later one ends before it is over.
    const slow = lichessGame({ id: 'slowgame', status: 'started' })
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5))
    const server = lichessServer(account)
    await run('latest', undefined, {
      fetchImpl: async (input, init) => {
        const answer = await server(input, init)
        if (String(input).includes('ongoing')) {
          await pause()
          slow.createdAt = Date.now()
          await pause()
          account.push(slow, lichessGame({ id: 'fast0001', createdAt: Date.now() }))
          await pause()
        }
        return answer
      },
    })
    expect(await has('fast0001')).toBe(true)
    slow.status = 'mate'
    await run()
    expect(await has('slowgame')).toBe(true)
  })

  describe('going back in time', () => {
    it('gets past a long run of variants, on request and on a first import', async () => {
      account.push(...many(5, 'old', 0), ...many(250, 'v', 1, { variant: 'chess960' }), ...many(3, 'new', 2))
      expect(await run('latest', 100)).toMatchObject({ added: 8, skipped: 250, older: 'start' })

      globalThis.indexedDB = new IDBFactory()
      store = await GameStore.open()
      expect(await run('latest', 3)).toMatchObject({ added: 3, skipped: 0, older: 'more' })
      expect(await run('older', 5)).toMatchObject({ added: 5, skipped: 250, older: 'more' })
      expect(await run('older', 5)).toMatchObject({ added: 0, older: 'start' })
    })

    it('gets past games stored for another player', async () => {
      const foe = { name: 'Foe', id: 'foe' }
      const shared = many(40, 's', 1, { players: { white: { user: foe }, black: { user: { name: 'TestUser', id: 'testuser' } } } })
      account.push(played('mine0001', 0), ...shared, played('mine0002', 2))
      await store.addGames(shared.map((raw) => toStoredGame(raw, 'foe')!))
      expect(await run('latest', 1)).toMatchObject({ added: 1 })
      expect(await run('older', 1)).toMatchObject({ added: 1, duplicates: 40 })
      expect(await store.countGames()).toBe(42)
    })

    it('stops after a bounded number of useless games, says so, and goes on from there', async () => {
      account.push(played('old00001', 0), ...many(MAX_EXTRA_LOOKED + 150, 'v', 1, { variant: 'chess960' }))
      expect(await run('latest', 100)).toMatchObject({ added: 0, skipped: MAX_EXTRA_LOOKED + 100, older: 'more' })
      expect(await store.importedRange('testuser')).toMatchObject({ count: 0 })
      expect(await run('older', 100)).toMatchObject({ added: 1, skipped: 50, older: 'start' })
    })

    it('can be cancelled in a run of variants, shows progress and goes on from there', async () => {
      account.push(played('old00001', 0), ...many(200, 'v', 1, { variant: 'chess960' }))
      const controller = new AbortController()
      const server = lichessServer(account)
      const cancelled = run('latest', 100, {
        signal: controller.signal,
        fetchImpl: async (input, init) => {
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
          return server(input, init)
        },
        onProgress: (summary) => {
          if (summary.skipped === 100) controller.abort()
        },
      })
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      expect(await run('older', 100)).toMatchObject({ added: 1, skipped: 100, older: 'start' })
    })

    it('does not take a short answer for the end of the history', async () => {
      account.push(...many(40, 'g', 0))
      const server = lichessServer(account)
      const short: typeof fetch = async (input, init) => {
        const lines = (await (await server(input, init)).text()).split('\n').filter(Boolean)
        return new Response(lines.slice(0, 15).join('\n'))
      }
      expect(await run('latest', 100, { fetchImpl: short })).toMatchObject({ added: 40, older: 'start' })
    })
  })

  describe('with a Lichess analysis asked for after the import', () => {
    it('updates the game and says so once', async () => {
      account.push(played('game0001', 0), played('game0002', 1), played('game0003', 2))
      await run()
      account[1].analysis = EVALS
      expect(await run()).toEqual({ added: 0, duplicates: 0, updated: 1, skipped: 0, failed: 0 })
      expect((await store.getGame('game0002'))?.evals).toHaveLength(7)
      expect(await run()).toEqual({ added: 0, duplicates: 0, skipped: 0, failed: 0 })
    })

    it('finds the analysis of the newest game, and asks for nothing when all games have one', async () => {
      account.push(played('game0001', 0))
      await run()
      account[0].analysis = EVALS
      expect(await run()).toMatchObject({ updated: 1 })
      await run()
      expect(params().some((sent) => sent.analysed)).toBe(false)
    })

    it('looks back a month by itself, and at everything on request', async () => {
      account.push(played('game0001', 0), played('game0002', 50), played('game0003', 60))
      await run()
      for (const game of account) game.analysis = EVALS
      expect(await run()).toMatchObject({ updated: 2 })
      expect(await run('analysis')).toEqual({ added: 0, duplicates: 0, updated: 1, skipped: 0, failed: 0 })
      expect(await run('analysis')).toEqual({ added: 0, duplicates: 0, skipped: 0, failed: 0 })
      expect(calls).toEqual([])
    })

    it('keeps an ordinary import small', async () => {
      account.push(...many(900, 'g', 0, { analysis: EVALS }), ...many(100, 'h', 1))
      await run()
      account.push(played('newgame1', 5))
      await run()
      expect(calls).toHaveLength(3)
      expect(params()[2]).toMatchObject({ analysed: 'true', max: String(ANALYSIS_LOOKBACK_MAX) })
      // A day more than needed, because the filter is not exact.
      expect(Number(params()[2].since)).toBe(START)
      expect(params()[2].until).toBeUndefined()
    })

    it('keeps the progress of practised drills', async () => {
      const { game, analysis } = scandinavian()
      const plies = movesFromSan(game.moves)
      account.push(lichessGame({ id: game.id, createdAt: START, moves: game.moves, winner: undefined, status: 'draw' }))
      const engine = fakeEngine((fen) => {
        const found = plies.findIndex((move) => move.fenBefore === fen)
        return analysis.evals[found < 0 ? plies.length : found]
      })
      const analyse = async () => {
        await runAnalysisQueue({ store, createEngine: async () => engine, classify: classifyMistake })
        await syncCards(store)
      }
      await run()
      await analyse()
      const practised = (await store.listCards()).map((card, i) => review(review(card, i % 2 === 0, 1000), true, 90_000_000))
      expect(new Set(practised.map((card) => card.kind)).size).toBeGreaterThan(1)
      await store.putCards(practised)
      const searches = engine.calls.length

      account[0].analysis = plies.map((_, ply) => {
        const { cp } = analysis.evals[ply + 1]
        const { best } = analysis.evals[ply]
        return best ? { eval: cp, best } : { eval: cp }
      })
      expect(await run()).toMatchObject({ updated: 1 })
      expect(await store.countOutdatedAnalyses()).toBe(1)
      expect(await store.listCards()).toEqual(practised)

      await analyse()
      expect(await store.getAnalysis(game.id)).toMatchObject({ source: 'lichess', rules: ANALYSIS_RULES })
      expect(engine.calls).toHaveLength(searches)
      expect(await store.listCards()).toEqual(practised)
    })
  })
})
