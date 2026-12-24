// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDB, type IDBPDatabase } from 'idb'
import { ageAnalyses } from './__fixtures__/engine'
import type { FlaggedMove, GameAnalysis, Severity } from './analysis/types'
import { ANALYSIS_RULES } from './analysis/rules'
import type { StoredGame } from './game'
import { GameStore, type LabelledMistake } from './store'
import { newCard } from './training/scheduler'
import { scandinavian } from './training/drillFixtures'
import { buildDrills } from './training/drills'
import { planSession } from './training/session'
import type { DrillKind, ReviewCard } from './training/types'

/** A moment when Lichess existed, for tests about imported time. */
const T = 1_700_000_000_000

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

function analysis(gameId: string): GameAnalysis {
  return { gameId, source: 'engine', depth: 10, evals: [{ cp: 10 }, { cp: 20 }, { cp: -300 }], analysedAt: 1 }
}

function mistake(ply: number, severity: Severity = 'blunder', labels: LabelledMistake['labels'] = []): LabelledMistake {
  const flagged: FlaggedMove = {
    ply,
    color: ply % 2 === 0 ? 'w' : 'b',
    san: 'e5',
    uci: 'e7e5',
    fenBefore: 'before',
    fenAfter: 'after',
    evalBefore: { cp: 20 },
    evalAfter: { cp: -300 },
    winChanceLoss: 0.3,
    severity,
    missedMate: false,
    allowedMate: false,
  }
  return { ...flagged, labels }
}

function card(gameId: string, ply: number, dueAt = 0, kind: DrillKind = 'find-better-move'): ReviewCard {
  return {
    id: `${kind}:${gameId}:${ply}`,
    kind,
    gameId,
    ply,
    dueAt,
    intervalDays: 3,
    ease: 2.3,
    streak: 2,
    lapses: 1,
    reviews: 4,
    createdAt: 1,
    lastReviewedAt: 2,
  }
}

/** Creates the stores of version 1 of the app. */
function createVersion1(database: IDBPDatabase): void {
  const games = database.createObjectStore('games', { keyPath: 'id' })
  games.createIndex('playedAt', 'playedAt')
  games.createIndex('importedFor', ['importedFor', 'playedAt'])
  database.createObjectStore('settings')
}

/** Adds the stores that version 2 of the app added. */
function createVersion2(database: IDBPDatabase): void {
  const analyses = database.createObjectStore('analyses', { keyPath: 'gameId' })
  analyses.createIndex('error', 'error')
  const mistakes = database.createObjectStore('mistakes', { keyPath: 'id' })
  mistakes.createIndex('game', ['gameId', 'ply'])
  mistakes.createIndex('newest', ['playedAt', 'gameId', 'ply'])
  mistakes.createIndex('severity', 'severity')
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
    expect(await store.addGames([lichessCopy])).toEqual({ added: 0, duplicates: 0, updated: 1 })
    expect((await store.listGames())[0]).toEqual(lichessCopy)

    expect(await store.addGames([pgnCopy])).toMatchObject({ added: 0, duplicates: 1 })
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
      game('a', T + 100, 'testuser'),
      game('b', T + 500, 'testuser'),
      game('c', T + 300, 'testuser'),
      game('d', T + 900, 'someoneelse'),
      game('e', 50),
    ])
    expect(await store.importedRange('TestUser')).toEqual({ count: 3, newest: T + 500, oldest: T + 100 })
    expect(await store.importedRange('nobody')).toBeNull()
  })

  it('saves and reads settings', async () => {
    expect(await store.getSetting('username')).toBeUndefined()
    await store.setSetting('username', 'TestUser')
    await store.setSetting('username', 'Other')
    expect(await store.getSetting('username')).toBe('Other')
  })
})

describe('GameStore upgrade from version 1', () => {
  it('keeps the stored games and settings and adds the analysis stores', async () => {
    store.close()
    globalThis.indexedDB = new IDBFactory()
    // The database exactly as version 1 of the app created it.
    const old = await openDB('chess-trainer', 1, {
      upgrade(database) {
        const games = database.createObjectStore('games', { keyPath: 'id' })
        games.createIndex('playedAt', 'playedAt')
        games.createIndex('importedFor', ['importedFor', 'playedAt'])
        database.createObjectStore('settings')
      },
    })
    await old.put('games', game('a', T + 100, 'testuser'))
    await old.put('games', game('b', T + 200, 'testuser'))
    await old.put('settings', 'TestUser', 'username')
    old.close()

    const upgraded = await GameStore.open()
    expect(await upgraded.listGames()).toEqual([game('b', T + 200, 'testuser'), game('a', T + 100, 'testuser')])
    expect(await upgraded.importedRange('testuser')).toEqual({ count: 2, newest: T + 200, oldest: T + 100 })
    expect(await upgraded.getSetting('username')).toBe('TestUser')

    expect(await upgraded.countAnalysedGames()).toBe(0)
    expect((await upgraded.listUnanalysedGames()).map((g) => g.id)).toEqual(['b', 'a'])
    await upgraded.saveAnalysis(analysis('b'), 200, [mistake(1)])
    expect((await upgraded.listUnanalysedGames()).map((g) => g.id)).toEqual(['a'])
    expect(await upgraded.listMistakes()).toHaveLength(1)
    upgraded.close()

    // Opening again does not run the upgrade a second time.
    const again = await GameStore.open()
    expect(await again.countGames()).toBe(2)
    expect(await again.countAnalysedGames()).toBe(1)
    again.close()
  })

  it('closes when a later version of the app upgrades the database in another tab', async () => {
    const later = await openDB('chess-trainer', 5)
    expect(later.version).toBe(5)
    later.close()
    await expect(store.countGames()).rejects.toThrow()
  })
})

describe('GameStore.open while another tab has version 1 open', () => {
  it('reports that it is blocked and opens once the other tab is closed', async () => {
    store.close()
    globalThis.indexedDB = new IDBFactory()
    const old = await openDB('chess-trainer', 1, {
      upgrade(database) {
        const games = database.createObjectStore('games', { keyPath: 'id' })
        games.createIndex('playedAt', 'playedAt')
        games.createIndex('importedFor', ['importedFor', 'playedAt'])
        database.createObjectStore('settings')
      },
    })
    await old.put('games', game('a', 100))

    let blocked!: () => void
    const wasBlocked = new Promise<void>((resolve) => (blocked = resolve))
    let settled = false
    const opening = GameStore.open(undefined, { onBlocked: blocked }).finally(() => (settled = true))

    await wasBlocked
    expect(settled).toBe(false)

    old.close()
    const upgraded = await opening
    expect(await upgraded.countGames()).toBe(1)
    expect(await upgraded.countAnalysedGames()).toBe(0)
    upgraded.close()
  })

  it('does not report a block when nothing is in the way', async () => {
    store.close()
    let blocked = false
    const reopened = await GameStore.open(undefined, { onBlocked: () => (blocked = true) })
    expect(blocked).toBe(false)
    reopened.close()
  })
})

describe('GameStore analyses', () => {
  beforeEach(async () => {
    await store.addGames([game('a', 100), game('c', 300), game('b', 200), game('d', 0)])
  })

  it('saves an analysis with its mistakes and reads them back', async () => {
    await store.saveAnalysis(analysis('b'), 200, [mistake(3, 'mistake', ['hung-piece']), mistake(11)])

    expect(await store.getAnalysis('b')).toEqual({ ...analysis('b'), rules: ANALYSIS_RULES })
    expect(await store.getAnalysis('a')).toBeUndefined()
    expect(await store.listGameMistakes('b')).toEqual([
      { ...mistake(3, 'mistake', ['hung-piece']), id: 'b:3', gameId: 'b', playedAt: 200 },
      { ...mistake(11), id: 'b:11', gameId: 'b', playedAt: 200 },
    ])
  })

  it('lists the games without an analysis, newest first, up to a limit', async () => {
    expect((await store.listUnanalysedGames()).map((g) => g.id)).toEqual(['c', 'b', 'a', 'd'])
    await store.saveAnalysis(analysis('c'), 300, [])
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])

    expect(await store.listUnanalysedGames()).toEqual([game('b', 200), game('d', 0)])
    expect((await store.listUnanalysedGames(1)).map((g) => g.id)).toEqual(['b'])
    expect(await store.countAnalysedGames()).toBe(2)
  })

  it('lists games without an analysis before those due to be analysed again', async () => {
    // Newest first the ids are c, b, a, d.
    await store.saveAnalysis(analysis('c'), 300, [])
    await store.saveAnalysis(analysis('a'), 100, [])
    await ageAnalyses()
    const listed = async (limit?: number) => (await store.listUnanalysedGames(limit)).map((g) => g.id)
    expect(await listed()).toEqual(['b', 'd', 'c', 'a'])
    expect(await listed(1)).toEqual(['b'])
    expect(await listed(3)).toEqual(['b', 'd', 'c'])
    await store.saveAnalysis(analysis('c'), 300, [])
    expect(await listed()).toEqual(['b', 'd', 'a'])
  })

  it('counts a game that could not be read as analysed and as failed', async () => {
    await store.saveAnalysis(analysis('c'), 300, [])
    await store.saveAnalysis({ ...analysis('a'), evals: [], error: 'Illegal move' }, 100, [])

    expect(await store.countAnalysedGames()).toBe(2)
    expect(await store.countFailedAnalyses()).toBe(1)
    expect((await store.listUnanalysedGames()).map((g) => g.id)).toEqual(['b', 'd'])
    expect((await store.getAnalysis('a'))?.error).toBe('Illegal move')
  })

  it('replaces the old mistakes of a game when it is analysed again', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5), mistake(9)])
    await store.saveAnalysis(analysis('b'), 200, [mistake(5)])

    const second = { ...analysis('a'), depth: 14, analysedAt: 2 }
    await store.saveAnalysis(second, 100, [mistake(5, 'inaccuracy'), mistake(7)])

    expect(await store.getAnalysis('a')).toEqual({ ...second, rules: ANALYSIS_RULES })
    expect((await store.listGameMistakes('a')).map((m) => [m.ply, m.severity])).toEqual([
      [5, 'inaccuracy'],
      [7, 'blunder'],
    ])
    // Another game's mistakes are untouched.
    expect((await store.listGameMistakes('b')).map((m) => m.id)).toEqual(['b:5'])
    expect(await store.countAnalysedGames()).toBe(2)
    expect(await store.listMistakes()).toHaveLength(3)
  })

  it('does not mix up games whose ids start the same way', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])
    await store.saveAnalysis(analysis('a:1'), 100, [mistake(2)])
    await store.saveAnalysis(analysis('a'), 100, [])

    expect(await store.listGameMistakes('a')).toEqual([])
    expect((await store.listGameMistakes('a:1')).map((m) => m.id)).toEqual(['a:1:2'])
  })

  it('saves nothing when one part of an analysis cannot be stored', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5)])

    const unstorable = { ...mistake(7), evalAfter: { cp: 0, toJSON: () => 0 } } as unknown as LabelledMistake
    const second = { ...analysis('a'), analysedAt: 2 }
    await expect(store.saveAnalysis(second, 100, [mistake(3), unstorable])).rejects.toThrow()

    // The first analysis and its mistakes are still there, whole.
    expect(await store.getAnalysis('a')).toEqual({ ...analysis('a'), rules: ANALYSIS_RULES })
    expect((await store.listGameMistakes('a')).map((m) => m.ply)).toEqual([1, 5])

    // The same holds for a game that had no analysis before.
    await expect(store.saveAnalysis(analysis('b'), 200, [mistake(3), unstorable])).rejects.toThrow()
    expect(await store.getAnalysis('b')).toBeUndefined()
    expect(await store.listGameMistakes('b')).toEqual([])
    expect(await store.countAnalysedGames()).toBe(1)
  })

  it('lists mistakes newest game first, with later moves first within a game', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(21)])
    await store.saveAnalysis(analysis('c'), 300, [mistake(4), mistake(30), mistake(8)])
    await store.saveAnalysis(analysis('b'), 200, [mistake(2)])
    await store.saveAnalysis(analysis('d'), 0, [mistake(6)])

    expect((await store.listMistakes()).map((m) => m.id)).toEqual(['c:30', 'c:8', 'c:4', 'b:2', 'a:21', 'a:1', 'd:6'])
    expect((await store.listMistakes(4)).map((m) => m.id)).toEqual(['c:30', 'c:8', 'c:4', 'b:2'])
  })

  it('counts mistakes by severity', async () => {
    expect(await store.countMistakesBySeverity()).toEqual({ blunder: 0, mistake: 0, inaccuracy: 0 })
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(3, 'inaccuracy'), mistake(5)])
    await store.saveAnalysis(analysis('b'), 200, [mistake(1, 'mistake'), mistake(3), mistake(9, 'inaccuracy')])

    expect(await store.countMistakesBySeverity()).toEqual({ blunder: 3, mistake: 1, inaccuracy: 2 })
  })

  it('keeps analyses after the database is reopened', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])
    store.close()
    const reopened = await GameStore.open()
    expect(await reopened.countAnalysedGames()).toBe(1)
    expect(await reopened.listMistakes()).toHaveLength(1)
  })

  it('drops the analysis and mistakes of a PGN copy that a Lichess copy replaces', async () => {
    const pgnCopy: StoredGame = { ...game('p', 400), source: 'pgn' }
    await store.addGames([pgnCopy])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1), mistake(4)])
    await store.saveAnalysis(analysis('a'), 100, [mistake(2)])
    expect((await store.listUnanalysedGames()).map((g) => g.id)).toEqual(['c', 'b', 'd'])

    // The same game arrives from Lichess with the user's colour and evaluations.
    const lichessCopy: StoredGame = { ...game('p', 400, 'testuser'), userColor: 'white', evals: [{ cp: 10 }, { cp: 20 }] }
    expect(await store.addGames([lichessCopy, game('a', 100)])).toEqual({ added: 0, duplicates: 1, updated: 1 })

    expect(await store.getAnalysis('p')).toBeUndefined()
    expect(await store.listGameMistakes('p')).toEqual([])
    // The game waits for analysis again, first in line.
    expect(await store.listUnanalysedGames(1)).toEqual([lichessCopy])
    // A duplicate that replaced nothing keeps its analysis.
    expect(await store.getAnalysis('a')).toEqual({ ...analysis('a'), rules: ANALYSIS_RULES })
    expect((await store.listMistakes()).map((m) => m.id)).toEqual(['a:2'])
    expect(await store.countMistakesBySeverity()).toEqual({ blunder: 1, mistake: 0, inaccuracy: 0 })
  })

  it('keeps the old analysis when the batch that would replace the game is not saved', async () => {
    const pgnCopy: StoredGame = { ...game('p', 400), source: 'pgn' }
    await store.addGames([pgnCopy])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1)])

    const broken = { ...game('x', 500) } as unknown as StoredGame
    Object.defineProperty(broken, 'id', { value: undefined, enumerable: true })
    await expect(store.addGames([game('p', 400, 'testuser'), broken])).rejects.toThrow()

    expect((await store.listGames(1))[0]).toEqual(pgnCopy)
    expect(await store.getAnalysis('p')).toEqual({ ...analysis('p'), rules: ANALYSIS_RULES })
    expect((await store.listGameMistakes('p')).map((m) => m.id)).toEqual(['p:1'])
  })

  it('stores the phase and the clock of a mistake', async () => {
    await store.saveAnalysis(analysis('a'), 100, [{ ...mistake(1), phase: 'endgame', clockSeconds: 12.5 }])
    expect((await store.listGameMistakes('a'))[0]).toMatchObject({ id: 'a:1', phase: 'endgame', clockSeconds: 12.5 })
  })

  it('reads one game', async () => {
    expect(await store.getGame('b')).toEqual(game('b', 200))
    expect(await store.getGame('nope')).toBeUndefined()
  })

  it('lists mistakes in batches by id', async () => {
    await store.saveAnalysis(analysis('b'), 200, [mistake(7)])
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(3), mistake(5)])

    const first = await store.listMistakesAfter(undefined, 2)
    expect(first.map((m) => m.id)).toEqual(['a:1', 'a:3'])
    expect((await store.listMistakesAfter('a:3', 2)).map((m) => m.id)).toEqual(['a:5', 'b:7'])
    expect(await store.listMistakesAfter('b:7', 2)).toEqual([])
  })

  it('replaces the labels, phase and clock of stored mistakes and keeps the rest', async () => {
    await store.saveAnalysis(analysis('a'), 100, [{ ...mistake(1), clockSeconds: 30 }, mistake(3), mistake(5)])
    const [one, three] = await store.listGameMistakes('a')

    const rewritten = await store.saveMistakeDetails([
      { expected: one, details: { labels: ['hung-piece'], phase: 'middlegame' } },
      { expected: three, details: { labels: [], phase: 'endgame', clockSeconds: 4.5 } },
      { expected: { ...one, id: 'a:99' }, details: { labels: ['missed-mate'], phase: 'opening' } },
    ])

    expect(rewritten).toBe(2)
    const [first, second, third] = await store.listGameMistakes('a')
    // The clock that the new values no longer carry is gone.
    expect(first).toEqual({ ...mistake(1, 'blunder', ['hung-piece']), phase: 'middlegame', id: 'a:1', gameId: 'a', playedAt: 100 })
    expect(second).toMatchObject({ id: 'a:3', labels: [], phase: 'endgame', clockSeconds: 4.5, san: 'e5' })
    expect(third).toEqual({ ...mistake(5), id: 'a:5', gameId: 'a', playedAt: 100 })
    // A mistake that is not stored was not created.
    expect(await store.listMistakes()).toHaveLength(3)
  })

  it('skips details that were worked out from a record that has changed since', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(3)])
    const [one, three] = await store.listGameMistakes('a')
    // The game is analysed again: another move at ply 1, the same move at ply 3.
    const other = { ...mistake(1), san: 'Qe7', uci: 'd8e7', fenBefore: 'elsewhere', labels: ['missed-capture' as const] }
    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [other, mistake(3)])

    const rewritten = await store.saveMistakeDetails([
      { expected: one, details: { labels: ['hung-piece'], phase: 'opening' } },
      { expected: three, details: { labels: ['hung-piece'], phase: 'opening' } },
    ])

    expect(rewritten).toBe(1)
    const [first, second] = await store.listGameMistakes('a')
    expect(first).toEqual({ ...other, id: 'a:1', gameId: 'a', playedAt: 100 })
    expect(second).toMatchObject({ id: 'a:3', labels: ['hung-piece'], phase: 'opening' })
  })

  it('saves none of a batch of details when one cannot be stored', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(3)])
    const [one, three] = await store.listGameMistakes('a')
    const unstorable = { labels: [], phase: { toJSON: () => 0 } } as unknown as { labels: []; phase: 'opening' }

    await expect(
      store.saveMistakeDetails([
        { expected: one, details: { labels: ['hung-piece'], phase: 'opening' } },
        { expected: three, details: unstorable },
      ]),
    ).rejects.toThrow()
    expect((await store.listGameMistakes('a')).map((m) => m.labels)).toEqual([[], []])
  })

  it('deletes a setting', async () => {
    await store.setSetting('x', '1')
    await store.deleteSetting('x')
    await store.deleteSetting('never set')
    expect(await store.getSetting('x')).toBeUndefined()
  })
})

describe('GameStore upgrade to the current version', () => {
  beforeEach(() => {
    store.close()
    globalThis.indexedDB = new IDBFactory()
  })

  it('upgrades a version 1 database that holds data, in one step', async () => {
    const old = await openDB('chess-trainer', 1, { upgrade: createVersion1 })
    await old.put('games', game('a', T + 100, 'testuser'))
    await old.put('games', game('b', T + 200, 'testuser'))
    await old.put('settings', 'TestUser', 'username')
    expect([...old.objectStoreNames]).toEqual(['games', 'settings'])
    old.close()

    const upgraded = await GameStore.open()
    expect(await upgraded.listGames()).toEqual([game('b', T + 200, 'testuser'), game('a', T + 100, 'testuser')])
    expect(await upgraded.importedRange('testuser')).toEqual({ count: 2, newest: T + 200, oldest: T + 100 })
    expect(await upgraded.getSetting('username')).toBe('TestUser')

    // The stores of version 2 and of version 3 are both there and work.
    await upgraded.saveAnalysis(analysis('a'), 100, [mistake(1)])
    expect(await upgraded.listGameMistakes('a')).toHaveLength(1)
    expect(await upgraded.countCards()).toBe(0)
    await upgraded.putCards([card('a', 1, 50), card('b', 3, 10)])
    expect((await upgraded.listDueCards(60)).map((c) => c.id)).toEqual(['find-better-move:b:3', 'find-better-move:a:1'])
    expect(await upgraded.deleteCardsForGame('a')).toBe(1)
    upgraded.close()

    const raw = await openDB('chess-trainer')
    expect(raw.version).toBe(4)
    expect([...raw.objectStoreNames]).toEqual(['analyses', 'cards', 'games', 'mistakes', 'settings'])
    raw.close()
  })

  it('upgrades a version 3 database: old analyses are redone and keep the cards that still apply', async () => {
    const old = await openDB('chess-trainer', 3, {
      upgrade(database) {
        createVersion1(database)
        createVersion2(database)
        const cards = database.createObjectStore('cards', { keyPath: 'id' })
        cards.createIndex('due', 'dueAt')
        cards.createIndex('game', ['gameId', 'ply'])
      },
    })
    await old.put('games', game('a', 100, 'testuser'))
    await old.put('analyses', analysis('a'))
    for (const ply of [3, 9]) await old.put('mistakes', { ...mistake(ply), id: `a:${ply}`, gameId: 'a', playedAt: 100 })
    const trained = { ...card('a', 3, 50), reviews: 5, streak: 4 }
    await old.put('cards', trained)
    await old.put('cards', card('a', 9, 50))
    old.close()

    const upgraded = await GameStore.open()
    expect((await upgraded.listUnanalysedGames()).map((g) => g.id)).toEqual(['a'])
    expect(await upgraded.countOutdatedAnalyses()).toBe(1)
    // Everything stays in use until the game is analysed again.
    expect(await upgraded.listGameMistakes('a')).toHaveLength(2)
    expect(await upgraded.countCards()).toBe(2)

    await upgraded.saveAnalysis(analysis('a'), 100, [mistake(3)])
    expect(await upgraded.listUnanalysedGames()).toEqual([])
    expect(await upgraded.countOutdatedAnalyses()).toBe(0)
    expect(await upgraded.listCards()).toEqual([trained])
    upgraded.close()
  })

  it('upgrades a version 2 database that holds data and keeps all of it', async () => {
    const old = await openDB('chess-trainer', 2, {
      upgrade(database) {
        createVersion1(database)
        createVersion2(database)
      },
    })
    await old.put('games', game('a', 100, 'testuser'))
    await old.put('games', game('b', 200, 'testuser'))
    await old.put('games', game('c', 300))
    await old.put('settings', 'TestUser', 'username')
    await old.put('analyses', analysis('a'))
    await old.put('analyses', { ...analysis('b'), evals: [], error: 'Illegal move' })
    const first = { ...mistake(3, 'mistake', ['hung-piece']), id: 'a:3', gameId: 'a', playedAt: 100, phase: 'opening' }
    const second = { ...mistake(9), id: 'a:9', gameId: 'a', playedAt: 100 }
    await old.put('mistakes', first)
    await old.put('mistakes', second)
    expect([...old.objectStoreNames]).toEqual(['analyses', 'games', 'mistakes', 'settings'])
    old.close()

    const upgraded = await GameStore.open()
    expect(await upgraded.listGames()).toEqual([game('c', 300), game('b', 200, 'testuser'), game('a', 100, 'testuser')])
    expect(await upgraded.getSetting('username')).toBe('TestUser')
    expect(await upgraded.getAnalysis('a')).toEqual(analysis('a'))
    expect(await upgraded.countAnalysedGames()).toBe(2)
    expect(await upgraded.countFailedAnalyses()).toBe(1)
    // Analyses from before the rules were recorded are due to be made again.
    expect((await upgraded.listUnanalysedGames()).map((g) => g.id)).toEqual(['c', 'b', 'a'])
    expect(await upgraded.countOutdatedAnalyses()).toBe(2)
    expect(await upgraded.listGameMistakes('a')).toEqual([first, second])
    expect((await upgraded.listMistakes()).map((m) => m.id)).toEqual(['a:9', 'a:3'])
    expect(await upgraded.countMistakesBySeverity()).toEqual({ blunder: 1, mistake: 1, inaccuracy: 0 })

    // The new store is empty and works, with both of its indexes.
    expect(await upgraded.listCards()).toEqual([])
    await upgraded.putCards([card('a', 9, 50), card('a', 3, 10), card('b', 1, 99)])
    expect((await upgraded.listDueCards(60)).map((c) => c.id)).toEqual(['find-better-move:a:3', 'find-better-move:a:9'])
    // Re-analysis after the upgrade tidies the cards of the old mistakes.
    await upgraded.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(9)])
    expect((await upgraded.listCards()).map((c) => c.id)).toEqual(['find-better-move:a:9', 'find-better-move:b:1'])
    upgraded.close()

    // Opening again does not run the upgrade a second time.
    const again = await GameStore.open()
    expect(await again.countGames()).toBe(3)
    expect(await again.countCards()).toBe(2)
    expect(await again.listMistakes()).toHaveLength(1)
    again.close()

    const raw = await openDB('chess-trainer')
    expect(raw.version).toBe(4)
    const cards = raw.transaction('cards').store
    expect(cards.keyPath).toBe('id')
    expect([...cards.indexNames]).toEqual(['due', 'game'])
    expect(cards.index('due').keyPath).toBe('dueAt')
    expect(cards.index('game').keyPath).toEqual(['gameId', 'ply'])
    raw.close()
  })
})

describe('GameStore cards', () => {
  const ids = (cards: ReviewCard[]) => cards.map((c) => c.id)

  it('stores cards and reads them back', async () => {
    expect(await store.countCards()).toBe(0)
    expect(await store.listCards()).toEqual([])
    expect(await store.getCard('find-better-move:a:1')).toBeUndefined()

    await store.putCards([card('b', 2, 20), card('a', 1, 10, 'spot-threat'), card('a', 1, 10)])

    expect(await store.countCards()).toBe(3)
    expect(await store.getCard('spot-threat:a:1')).toEqual(card('a', 1, 10, 'spot-threat'))
    // In the order of their ids.
    expect(await store.listCards()).toEqual([card('a', 1, 10), card('b', 2, 20), card('a', 1, 10, 'spot-threat')])
    await store.putCards([])
    expect(await store.countCards()).toBe(3)
  })

  it('replaces a card that is stored under the same id', async () => {
    await store.putCards([card('a', 1, 10), card('a', 2, 10)])
    const reviewed = { ...card('a', 1, 500), streak: 3, reviews: 5 }
    await store.putCards([reviewed])

    expect(await store.countCards()).toBe(2)
    expect(await store.getCard(reviewed.id)).toEqual(reviewed)
    // The index follows the new due time.
    expect(ids(await store.listDueCards(100))).toEqual(['find-better-move:a:2'])
    expect(ids(await store.listDueCards(500))).toEqual(['find-better-move:a:2', 'find-better-move:a:1'])
  })

  it('stores a card without a last review, as made for a new drill', async () => {
    const { lastReviewedAt: _never, ...fresh } = card('a', 1, 10)
    await store.putCards([fresh])
    expect(await store.getCard(fresh.id)).toEqual(fresh)
  })

  it('saves none of a batch of cards when one cannot be stored', async () => {
    await store.putCards([card('a', 1, 10)])
    const broken = { ...card('a', 3, 10), id: undefined } as unknown as ReviewCard
    await expect(store.putCards([{ ...card('a', 1, 999), streak: 9 }, card('a', 2, 10), broken])).rejects.toThrow()
    expect(await store.listCards()).toEqual([card('a', 1, 10)])
  })

  it('lists the cards that are due, the longest overdue first', async () => {
    await store.putCards([
      card('a', 1, 300),
      card('z', 1, 100),
      card('b', 1, 200),
      card('c', 1, 301),
      card('d', 1, -50),
      card('e', 1, 1e15),
    ])

    expect(ids(await store.listDueCards(300))).toEqual([
      'find-better-move:d:1',
      'find-better-move:z:1',
      'find-better-move:b:1',
      'find-better-move:a:1',
    ])
    // A card due exactly now is due, one due a millisecond later is not.
    expect(ids(await store.listDueCards(299))).not.toContain('find-better-move:a:1')
    expect(ids(await store.listDueCards(301))).toContain('find-better-move:c:1')
    expect(await store.listDueCards(-51)).toEqual([])
    expect(await store.listDueCards(Infinity)).toHaveLength(6)
  })

  it('lists cards due at the same moment in the order of their ids', async () => {
    await store.putCards([
      card('b', 1, 100, 'spot-threat'),
      card('b', 1, 100),
      card('a', 7, 100, 'safe-or-blunder'),
      card('a', 7, 100),
      card('c', 1, 99, 'spot-threat'),
    ])
    expect(ids(await store.listDueCards(100))).toEqual([
      'spot-threat:c:1',
      'find-better-move:a:7',
      'find-better-move:b:1',
      'safe-or-blunder:a:7',
      'spot-threat:b:1',
    ])
  })

  it('lists the date of every game, also when it is not known', async () => {
    await store.addGames([game('b', 200), game('a', 100), game('undated', 0)])
    expect([...(await store.listGameDates())].sort()).toEqual([
      ['a', 100],
      ['b', 200],
      ['undated', 0],
    ])
  })

  it('gives a session its overdue card even when many new cards are due longer', async () => {
    const day = 86_400_000
    const now = 100 * day
    // Twenty drills that were never practised: due since they were created.
    const fresh = Array.from({ length: 20 }, (_, i) => newCard({ id: `find-better-move:n:${i}`, kind: 'find-better-move', gameId: 'n', ply: i }, day))
    // One practised card that fell due yesterday.
    const reviewed: ReviewCard = { ...card('r', 1, now - day), lastReviewedAt: now - 4 * day }
    await store.putCards([...fresh, reviewed])

    const due = await store.listDueCards(now)
    expect(due).toHaveLength(21)
    const { game, analysis, mistakes } = scandinavian()
    const [drill] = buildDrills(game, analysis, mistakes)
    const session = await planSession(due, now, async () => ({ drill, game }), { gameLimit: 3 })
    expect(session.map((item) => item.card.id)).toEqual([
      reviewed.id,
      'find-better-move:n:0',
      'find-better-move:n:1',
      'find-better-move:n:2',
    ])
  })

  it('refuses a card that the indexes could not hold, and stores none of the batch', async () => {
    await store.putCards([card('a', 1, 10)])
    const bad: Partial<ReviewCard>[] = [
      { ply: Number.NaN },
      { ply: undefined },
      { ply: Infinity },
      { ply: '3' as unknown as number },
      { dueAt: Number.NaN },
      { dueAt: undefined },
      { dueAt: -Infinity },
      { dueAt: null as unknown as number },
    ]
    for (const fields of bad) {
      const broken = { ...card('a', 3, 10), ...fields } as ReviewCard
      await expect(store.putCards([card('a', 2, 10), broken])).rejects.toThrow('not a finite number')
    }
    expect(await store.listCards()).toEqual([card('a', 1, 10)])
  })

  it('deletes none of the cards of a game when one cannot be deleted', async () => {
    await store.putCards([card('a', 1), card('a', 2), card('a', 3), card('b', 1)])

    await expect(failOnSecondCardDelete(() => store.deleteCardsForGame('a'))).rejects.toThrow('disk is full')

    expect(await store.listCards()).toEqual([card('a', 1), card('a', 2), card('a', 3), card('b', 1)])
    expect(await store.deleteCardsForGame('a')).toBe(3)
    expect(await store.countCards()).toBe(1)
  })

  it('deletes the cards of one game and no others', async () => {
    await store.putCards([
      card('a', 1),
      card('a', 1, 0, 'spot-threat'),
      card('a', 30, 0, 'safe-or-blunder'),
      card('a:1', 2),
      card('b', 1),
      card('', 1),
    ])

    expect(await store.deleteCardsForGame('a')).toBe(3)
    expect(ids(await store.listCards())).toEqual(['find-better-move::1', 'find-better-move:a:1:2', 'find-better-move:b:1'])
    expect(await store.deleteCardsForGame('a')).toBe(0)
    expect(await store.deleteCardsForGame('nope')).toBe(0)
    expect(await store.countCards()).toBe(3)
  })

  it('lists the keys of games, analyses, mistakes and cards without their records', async () => {
    await store.addGames([game('a', 1), game('b', 2), game('c', 3)])
    await store.saveAnalysis(analysis('a'), 1, [mistake(4), mistake(10)])
    await store.saveAnalysis({ ...analysis('b'), error: 'broken' }, 2, [])
    await store.putCards([card('a', 4), card('a', 4, 0, 'spot-threat')])

    expect(await store.listKeys()).toEqual({
      games: ['a', 'b', 'c'],
      analysed: ['a', 'b'],
      failed: ['b'],
      mistakes: ['a:10', 'a:4'],
      cards: ['find-better-move:a:4', 'spot-threat:a:4'],
      analysedAt: new Map([
        ['a', 1],
        ['b', 1],
      ]),
    })
    // An analysis made with earlier rules is there, but not as an up-to-date one.
    await ageAnalyses()
    await store.saveAnalysis({ ...analysis('b'), analysedAt: 7 }, 2, [])
    expect(await store.listKeys()).toMatchObject({ analysed: ['a', 'b'], analysedAt: new Map([['b', 7]]) })
  })

  it('deletes cards by id and leaves the others of the game', async () => {
    await store.putCards([card('a', 1), card('a', 2), card('a', 2, 0, 'spot-threat'), card('b', 1)])

    await store.deleteCards(['find-better-move:a:2', 'find-better-move:nope:9'])
    await store.deleteCards([])

    expect(ids(await store.listCards())).toEqual(['find-better-move:a:1', 'find-better-move:b:1', 'spot-threat:a:2'])
  })

  it('changes the cards of a game without touching progress made since', async () => {
    await store.addGames([game('a', 1)])
    await store.saveAnalysis(analysis('a'), 1, [mistake(4), mistake(6), mistake(8)])
    await store.putCards([card('a', 4), card('a', 6)])
    const seen = await store.readGameRecords('a')
    expect(seen).toMatchObject({ game: { id: 'a' }, analysis: { gameId: 'a' }, cards: [{ ply: 4 }, { ply: 6 }] })
    expect(seen.mistakes).toHaveLength(3)

    // Answered since: neither deleted nor replaced.
    const answered = { ...card('a', 6), reviews: 9 }
    await store.putCards([answered])
    const add = [{ ...card('a', 6), reviews: 0 }, card('a', 8)]
    expect(await store.changeGameCards('a', seen, seen.cards, add)).toEqual({ created: 1, deleted: 1 })
    expect(await store.listCards()).toEqual([answered, card('a', 8)])

    // Another analysis since: nothing is changed at all.
    await store.saveAnalysis({ ...analysis('a'), analysedAt: 5 }, 1, [mistake(4), mistake(6), mistake(8)])
    expect(await store.changeGameCards('a', seen, [answered], [card('a', 4)])).toBeNull()
    expect(await store.listCards()).toEqual([answered, card('a', 8)])
  })

  it('deletes no card by id when one cannot be deleted', async () => {
    await store.putCards([card('a', 1), card('a', 2), card('b', 1)])

    await expect(
      failOnSecondCardDelete(() => store.deleteCards(['find-better-move:a:1', 'find-better-move:a:2'])),
    ).rejects.toThrow('disk is full')

    expect(await store.countCards()).toBe(3)
  })

  it('keeps cards after the database is reopened', async () => {
    await store.putCards([card('a', 1, 10)])
    store.close()
    const reopened = await GameStore.open()
    expect(await reopened.listCards()).toEqual([card('a', 1, 10)])
    reopened.close()
  })
})

describe('GameStore cards and their source', () => {
  const ids = (cards: ReviewCard[]) => cards.map((c) => c.id)

  beforeEach(async () => {
    await store.addGames([game('a', 100), game('b', 200)])
  })

  it('keeps the cards of moves that are still mistakes when a game is analysed again', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5), mistake(9)])
    await store.saveAnalysis(analysis('b'), 200, [mistake(5)])
    await store.putCards([
      card('a', 1),
      card('a', 5),
      card('a', 5, 0, 'spot-threat'),
      card('a', 9, 0, 'safe-or-blunder'),
      card('b', 5),
      card('b', 7),
    ])

    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(5, 'inaccuracy'), mistake(7)])

    // Ply 5 is still a mistake: both of its cards keep their progress.
    // Plies 1 and 9 are not mistakes any more. The other game is untouched.
    expect(await store.listCards()).toEqual([
      card('a', 5),
      card('b', 5),
      card('b', 7),
      card('a', 5, 0, 'spot-threat'),
    ])
  })

  it('deletes the card of a move that is a mistake only since the new analysis', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])
    // A drill on a move that was fine: the answer it taught has changed.
    await store.putCards([card('a', 1, 0, 'safe-or-blunder'), card('a', 4, 0, 'safe-or-blunder')])

    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(1), mistake(4)])

    expect(ids(await store.listCards())).toEqual(['safe-or-blunder:a:1'])
  })

  it('keeps both kinds of card when the same analysis is saved again', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5)])
    const cards = [
      // On mistakes.
      card('a', 1),
      card('a', 5, 0, 'spot-threat'),
      card('a', 5, 0, 'safe-or-blunder'),
      // On a move that was fine, practised for a while.
      { ...card('a', 8, 0, 'safe-or-blunder'), reviews: 5, intervalDays: 30 },
    ]
    await store.putCards(cards)

    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5)])
    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(5), mistake(1)])

    expect(await store.listCards()).toEqual([cards[0], cards[2], cards[3], cards[1]])
  })

  it('deletes the card of a safe move that becomes a mistake', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])
    await store.putCards([card('a', 8, 0, 'safe-or-blunder'), card('a', 10, 0, 'safe-or-blunder')])

    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(1), mistake(8)])

    expect(ids(await store.listCards())).toEqual(['safe-or-blunder:a:10'])
  })

  it('deletes every card of a mistake that stops being one', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5)])
    await store.putCards([
      card('a', 1),
      card('a', 5),
      card('a', 5, 0, 'spot-threat'),
      // It taught that the move was a blunder, which is no longer so.
      card('a', 5, 0, 'safe-or-blunder'),
    ])

    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(1)])

    expect(ids(await store.listCards())).toEqual(['find-better-move:a:1'])
  })

  it('deletes a card of another kind that sits on a move that is not a mistake', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])
    await store.putCards([card('a', 8), card('a', 8, 0, 'spot-threat'), card('a', 8, 0, 'safe-or-blunder')])

    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])

    expect(ids(await store.listCards())).toEqual(['safe-or-blunder:a:8'])
  })

  it('applies the same rule to a first analysis and to one saved with an error', async () => {
    await store.putCards([card('a', 3), card('a', 3, 0, 'safe-or-blunder'), card('a', 8, 0, 'safe-or-blunder')])
    // No analysis before: ply 3 becomes a mistake, ply 8 stays fine.
    await store.saveAnalysis(analysis('a'), 100, [mistake(3)])
    expect(ids(await store.listCards())).toEqual(['safe-or-blunder:a:8'])

    await store.putCards([card('a', 3)])
    await store.saveAnalysis({ ...analysis('a'), evals: [], error: 'Illegal move' }, 100, [])
    expect(ids(await store.listCards())).toEqual(['safe-or-blunder:a:8'])
  })

  it('deletes all cards of a game whose new analysis has no mistakes or failed', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(3)])
    await store.saveAnalysis(analysis('b'), 200, [mistake(1)])
    await store.putCards([card('a', 1), card('a', 3), card('b', 1)])

    await store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [])
    expect(ids(await store.listCards())).toEqual(['find-better-move:b:1'])

    await store.saveAnalysis({ ...analysis('b'), evals: [], error: 'Illegal move' }, 200, [])
    expect(await store.countCards()).toBe(0)
  })

  it('does not mix up the cards of games whose ids start the same way', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1)])
    await store.saveAnalysis(analysis('a:1'), 100, [mistake(1)])
    await store.putCards([card('a', 1), card('a:1', 1)])

    await store.saveAnalysis(analysis('a'), 100, [])

    expect(ids(await store.listCards())).toEqual(['find-better-move:a:1:1'])
  })

  it('keeps the same card through several analyses of the same mistake', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(5)])
    await store.putCards([card('a', 5, 777)])
    for (let i = 2; i < 5; i++) await store.saveAnalysis({ ...analysis('a'), analysedAt: i }, 100, [mistake(5)])
    expect(await store.listCards()).toEqual([card('a', 5, 777)])
  })

  it('leaves the cards as they were when the new analysis cannot be stored', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5)])
    await store.putCards([card('a', 1), card('a', 5)])

    const unstorable = { ...mistake(7), evalAfter: { cp: 0, toJSON: () => 0 } } as unknown as LabelledMistake
    await expect(store.saveAnalysis({ ...analysis('a'), analysedAt: 2 }, 100, [mistake(5), unstorable])).rejects.toThrow()

    expect(await store.listCards()).toEqual([card('a', 1), card('a', 5)])
    expect((await store.listGameMistakes('a')).map((m) => m.ply)).toEqual([1, 5])
  })

  it('restores a card that was already deleted when a later step of the analysis fails', async () => {
    await store.saveAnalysis(analysis('a'), 100, [mistake(1), mistake(5), mistake(9)])
    await store.putCards([card('a', 1), card('a', 5), card('a', 9)])

    const second = { ...analysis('a'), analysedAt: 2 }
    await expect(failOnSecondCardDelete(() => store.saveAnalysis(second, 100, [mistake(5)]))).rejects.toThrow('disk is full')

    expect(await store.listCards()).toEqual([card('a', 1), card('a', 5), card('a', 9)])
    expect(await store.getAnalysis('a')).toEqual({ ...analysis('a'), rules: ANALYSIS_RULES })
    expect((await store.listGameMistakes('a')).map((m) => m.ply)).toEqual([1, 5, 9])
    // Without the error the same call goes through.
    await store.saveAnalysis(second, 100, [mistake(5)])
    expect(await store.listCards()).toEqual([card('a', 5)])
  })

  it('restores a card that was already deleted when replacing a game fails', async () => {
    const pgnCopy: StoredGame = { ...game('p', 400), source: 'pgn' }
    await store.addGames([pgnCopy])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1), mistake(4)])
    await store.putCards([card('p', 1), card('p', 4)])

    await expect(failOnSecondCardDelete(() => store.addGames([{ ...game('p', 400, 'testuser'), userColor: 'white' }]))).rejects.toThrow('disk is full')

    expect(await store.listCards()).toEqual([card('p', 1), card('p', 4)])
    expect(await store.getGame('p')).toEqual(pgnCopy)
    expect(await store.getAnalysis('p')).toEqual({ ...analysis('p'), rules: ANALYSIS_RULES })
    expect((await store.listGameMistakes('p')).map((m) => m.ply)).toEqual([1, 4])
  })

  it('drops the cards of a PGN copy when the Lichess copy that replaces it is of the other side', async () => {
    const pgnCopy: StoredGame = { ...game('p', 400), source: 'pgn' }
    await store.addGames([pgnCopy])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1), mistake(4)])
    await store.saveAnalysis(analysis('a'), 100, [mistake(2)])
    await store.putCards([card('p', 1), card('p', 4, 0, 'spot-threat'), card('a', 2), card('b', 3)])

    const lichessCopy: StoredGame = { ...game('p', 400, 'testuser'), userColor: 'white' }
    expect(await store.addGames([lichessCopy, game('a', 100), game('c', 300)])).toEqual({
      added: 1,
      duplicates: 1,
      updated: 1,
    })

    // A duplicate that replaced nothing keeps its cards, and so does a game that was not in the batch.
    expect(ids(await store.listCards())).toEqual(['find-better-move:a:2', 'find-better-move:b:3'])
  })

  it('drops the cards when the Lichess copy has other moves', async () => {
    await store.addGames([{ ...game('p', 400), source: 'pgn' }])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1)])
    await store.putCards([card('p', 1)])

    await store.addGames([{ ...game('p', 400, 'testuser'), moves: 'e4 e5 Nf3' }])
    expect(await store.listCards()).toEqual([])
    expect(await store.listGameMistakes('p')).toEqual([])
    expect(await store.getAnalysis('p')).toBeUndefined()
  })

  it('keeps the progress when the Lichess copy has the same moves and side, and has the game analysed again', async () => {
    const pgnCopy: StoredGame = { ...game('p', 400), source: 'pgn', userColor: 'white', moves: 'e4 e5 Qh5 Ke7 Qxe5' }
    await store.addGames([pgnCopy])
    await store.saveAnalysis(analysis('p'), 400, [mistake(2), mistake(4)])
    await store.putCards([card('p', 2), card('p', 4)])
    expect(await store.listUnanalysedGames()).not.toContainEqual(pgnCopy)

    // Only the mate sign differs, which is not another move.
    const lichessCopy: StoredGame = { ...pgnCopy, source: 'lichess', importedFor: 'testuser', moves: 'e4 e5 Qh5 Ke7 Qxe5#' }
    expect(await store.addGames([lichessCopy])).toEqual({ added: 0, duplicates: 0, updated: 1 })

    expect(await store.listCards()).toEqual([card('p', 2), card('p', 4)])
    expect((await store.listGameMistakes('p')).map((m) => m.ply)).toEqual([2, 4])
    expect(await store.getAnalysis('p')).toEqual(analysis('p'))
    expect(await store.listUnanalysedGames()).toContainEqual(lichessCopy)

    // The new analysis tidies up: only the move that is still a mistake keeps its card.
    await store.saveAnalysis({ ...analysis('p'), source: 'lichess' }, 400, [mistake(4)], lichessCopy)
    expect(await store.listCards()).toEqual([card('p', 4)])
  })

  it('keeps the cards when the batch that would replace the game is not saved', async () => {
    const pgnCopy: StoredGame = { ...game('p', 400), source: 'pgn' }
    await store.addGames([pgnCopy])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1)])
    await store.putCards([card('p', 1), card('p', 1, 0, 'spot-threat')])

    const broken = { ...game('x', 500) } as unknown as StoredGame
    Object.defineProperty(broken, 'id', { value: undefined, enumerable: true })
    await expect(store.addGames([game('p', 400, 'testuser'), broken])).rejects.toThrow()

    expect(await store.listCards()).toEqual([card('p', 1), card('p', 1, 0, 'spot-threat')])
    expect((await store.listGames(1))[0]).toEqual(pgnCopy)
  })
})

/**
 * Runs `action` with a storage error on the second card that is deleted. The
 * first card is really deleted before that, inside the same transaction.
 */
async function failOnSecondCardDelete<T>(action: () => Promise<T>): Promise<T> {
  const original = IDBObjectStore.prototype.delete
  let deleted = 0
  IDBObjectStore.prototype.delete = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
    if (this.name === 'cards' && ++deleted === 2) throw new DOMException('The disk is full', 'QuotaExceededError')
    return original.call(this, key)
  }
  try {
    return await action()
  } finally {
    IDBObjectStore.prototype.delete = original
    expect(deleted).toBeGreaterThanOrEqual(2)
  }
}

describe('GameStore.addGames and the side of the user', () => {
  const upload = (userColor?: 'white' | 'black'): StoredGame => {
    const stored: StoredGame = { ...game('p', 400), source: 'pgn' }
    if (userColor) stored.userColor = userColor
    return stored
  }

  it('sets the side of a stored game that had none and marks its analysis as due', async () => {
    expect(await store.addGames([upload(), game('a', 100)])).toEqual({ added: 2, duplicates: 0, sideUnknown: 1 })
    await store.saveAnalysis(analysis('p'), 400, [mistake(1)])

    expect(await store.addGames([upload('black')])).toEqual({ added: 0, duplicates: 1, sidesSet: 1 })
    expect(await store.getGame('p')).toEqual(upload('black'))
    expect(await store.getAnalysis('p')).toEqual(analysis('p'))
    expect(await store.listGameMistakes('p')).toHaveLength(1)
    // After the game that was never analysed.
    expect(await store.listUnanalysedGames()).toEqual([game('a', 100), upload('black')])
  })

  it('never changes a side that is known', async () => {
    await store.addGames([upload('black')])
    await store.saveAnalysis(analysis('p'), 400, [mistake(1)])
    expect(await store.addGames([upload('white')])).toEqual({ added: 0, duplicates: 1 })
    // An upload without the name says nothing about a game whose side is known.
    expect(await store.addGames([upload()])).toEqual({ added: 0, duplicates: 1 })
    expect(await store.getGame('p')).toEqual(upload('black'))
    expect((await store.getAnalysis('p'))?.rules).toBe(ANALYSIS_RULES)
  })
})

describe('GameStore.saveAnalysis for a game that changed meanwhile', () => {
  const before: StoredGame = { ...game('a', 100), source: 'pgn', evals: [{ cp: 1 }, { cp: 2 }] }

  it.each<[string, Partial<StoredGame>]>([
    ['source', { source: 'lichess' }],
    ['side', { userColor: 'white' }],
    ['moves', { moves: 'd4 d5' }],
    ['evaluations', { evals: [{ cp: 1 }, { cp: 3 }] }],
  ])('saves nothing when the %s changed', async (_what, change) => {
    await store.addGames([{ ...before, ...change }])
    await store.putCards([card('a', 1)])
    expect(await store.saveAnalysis(analysis('a'), 100, [mistake(3)], before)).toBe(false)
    expect(await store.getAnalysis('a')).toBeUndefined()
    expect(await store.listMistakes()).toEqual([])
    expect(await store.listCards()).toEqual([card('a', 1)])
  })

  it('saves nothing for a game that is gone', async () => {
    expect(await store.saveAnalysis(analysis('a'), 100, [mistake(3)], before)).toBe(false)
    expect(await store.countAnalysedGames()).toBe(0)
    expect(await store.listMistakes()).toEqual([])
  })

  it('saves when only something else changed', async () => {
    await store.addGames([{ ...before, opening: 'Another name' }])
    expect(await store.saveAnalysis(analysis('a'), 100, [mistake(3)], before)).toBe(true)
    expect(await store.countAnalysedGames()).toBe(1)
  })
})

describe('GameStore owners', () => {
  const lichess = (id: string, name: string): StoredGame => ({
    ...game(id, 100, name.toLowerCase()),
    white: { name },
    userColor: 'white',
  })
  const upload = (id: string, name?: string): StoredGame => ({
    ...game(id, 200),
    source: 'pgn',
    black: { name: name ?? 'Somebody' },
    ...(name ? { userColor: 'black' as const } : {}),
  })

  beforeEach(async () => {
    await store.addGames([lichess('l1', 'Right'), lichess('w1', 'Wrong'), lichess('w2', 'Wrong'), upload('w3', 'wrong'), upload('u1')])
    for (const id of ['l1', 'w1', 'w3', 'u1']) await store.saveAnalysis(analysis(id), 100, [mistake(1), mistake(3)])
    await store.putCards([card('l1', 1), card('w1', 1), { ...card('w3', 1), reviews: 0 }])
    await store.setSetting('username', 'wrong')
  })

  it('lists whose games are stored, uploads without a side last', async () => {
    expect(await store.listOwners()).toEqual([
      { key: 'wrong', name: 'Wrong', games: 3, drills: 2, practised: 1, shared: 0 },
      { key: 'right', name: 'Right', games: 1, drills: 1, practised: 1, shared: 0 },
      { key: null, name: '', games: 1, drills: 0, practised: 0, shared: 0 },
    ])
  })

  it('removes the games of one player with everything that belongs to them', async () => {
    expect(await store.removeOwner('wrong')).toEqual({ removed: 3, handedOver: 0 })
    expect(await store.listKeys()).toEqual({
      games: ['l1', 'u1'],
      analysed: ['l1', 'u1'],
      failed: [],
      mistakes: ['l1:1', 'l1:3', 'u1:1', 'u1:3'],
      cards: ['find-better-move:l1:1'],
      analysedAt: new Map([
        ['l1', 1],
        ['u1', 1],
      ]),
    })
    expect(await store.getSetting('username')).toBeUndefined()
    expect(await store.importedRange('wrong')).toBeNull()
  })

  it('removes the uploads without a known side and keeps the saved username', async () => {
    expect(await store.removeOwner(null)).toEqual({ removed: 1, handedOver: 0 })
    expect((await store.listKeys()).games).toEqual(['l1', 'w1', 'w2', 'w3'])
    expect(await store.getSetting('username')).toBe('wrong')
  })

  it('hands a game over to the other player when no import would bring it back', async () => {
    const between = (id: string, playedAt: number): StoredGame => ({
      ...game(id, playedAt, 'foe'),
      white: { name: 'Foe' },
      black: { name: 'Me' },
      userColor: 'white',
      evals: [{ cp: 1 }],
    })
    const mine = (id: string, playedAt: number): StoredGame => ({
      ...game(id, playedAt, 'me'),
      white: { name: 'Me' },
      userColor: 'white',
    })
    await store.addGames([
      between('older', T + 500),
      between('inside', T + 2000),
      between('newer', T + 3500),
      { ...between('other', T + 2000), black: { name: 'Third' } },
    ])
    await store.saveAnalysis(analysis('inside'), T + 2000, [mistake(0), mistake(2)])
    await store.putCards([card('inside', 0)])
    await store.addGames([mine('m1', T + 1000), between('inside', T + 2000), mine('m2', T + 3000)])
    expect((await store.listOwners()).find((owner) => owner.key === 'foe')).toMatchObject({ games: 4, shared: 1 })

    expect(await store.removeOwner('foe')).toEqual({ removed: 3, handedOver: 1 })

    expect(await store.getGame('inside')).toEqual({ ...between('inside', T + 2000), importedFor: 'me', userColor: 'black' })
    expect(await store.listGameMistakes('inside')).toEqual([])
    expect((await store.listCards()).filter((c) => c.gameId === 'inside')).toEqual([])
    expect((await store.listUnanalysedGames()).map((g) => g.id)).toContain('inside')
    // The other two games against Me are outside the time covered, where the next import asks for them.
    expect(await store.importedRange('me')).toEqual({ count: 3, oldest: T + 1000, newest: T + 3000 })
    for (const id of ['older', 'newer', 'other']) expect(await store.getGame(id)).toBeUndefined()
  })

  it('removes nothing when a part of it fails', async () => {
    const before = await store.listKeys()
    const original = IDBObjectStore.prototype.delete
    let calls = 0
    IDBObjectStore.prototype.delete = function (key) {
      if (++calls === 5) throw new Error('disk is full')
      return original.call(this, key)
    }
    try {
      await expect(store.removeOwner('wrong')).rejects.toThrow('disk is full')
    } finally {
      IDBObjectStore.prototype.delete = original
    }
    expect(await store.listKeys()).toEqual(before)
    expect(await store.getSetting('username')).toBe('wrong')
  })
})

describe('GameStore.addGames with a Lichess copy that has an analysis', () => {
  const plain: StoredGame = { ...game('a', 100, 'me'), userColor: 'white' }
  const evals = [{ cp: 10 }, { cp: 20 }]
  const division = { middle: 1 }

  beforeEach(async () => {
    await store.addGames([plain])
    await store.saveAnalysis(analysis('a'), 100, [mistake(0)])
    await store.putCards([card('a', 0)])
  })

  it('takes the analysis, keeps the rest and marks the game as due', async () => {
    // Fetched for the other player, so the copy is of the other side.
    const copy: StoredGame = { ...plain, importedFor: 'foe', userColor: 'black', evals, division }
    expect(await store.addGames([copy])).toEqual({ added: 0, duplicates: 0, updated: 1 })
    expect(await store.getGame('a')).toEqual({ ...plain, evals, division })
    expect(await store.getAnalysis('a')).toEqual(analysis('a'))
    expect(await store.listGameMistakes('a')).toHaveLength(1)
    expect(await store.listCards()).toEqual([card('a', 0)])
  })

  it.each<[string, Partial<StoredGame>]>([
    ['without evaluations', { clocks: [1, 2] }],
    ['with an empty list of them', { evals: [] }],
    ['with other moves', { moves: 'd4 d5', evals }],
    ['from a PGN file', { source: 'pgn', evals }],
  ])('changes nothing for a copy %s', async (_what, change) => {
    expect(await store.addGames([{ ...plain, ...change }])).toEqual({ added: 0, duplicates: 1 })
    expect(await store.getGame('a')).toEqual(plain)
    expect(await store.countOutdatedAnalyses()).toBe(0)
  })

  it('never replaces an analysis with none or with another one', async () => {
    await store.addGames([{ ...plain, evals }])
    await store.saveAnalysis(analysis('a'), 100, [mistake(0)])
    expect(await store.addGames([plain, { ...plain, evals: [{ cp: 99 }] }])).toEqual({ added: 0, duplicates: 2 })
    expect(await store.getGame('a')).toEqual({ ...plain, evals })
    expect(await store.countOutdatedAnalyses()).toBe(0)
  })
})

describe('GameStore and what the imports have covered', () => {
  it('knows it from the games when nothing was saved, and from the saved state otherwise', async () => {
    expect(await store.importState('Me')).toBeNull()
    await store.addGames([game('a', T + 100, 'me'), game('b', T + 300, 'me')])
    expect(await store.importState('Me')).toEqual({
      user: 'me',
      from: T + 100,
      to: T + 300,
      ongoing: [],
      recheckFrom: T + 100,
    })
    const state = { user: 'me', from: T + 50, to: T + 900, ongoing: [{ id: 'slowgame', createdAt: T + 60 }] }
    await store.saveImportState(state)
    expect(await store.importState('Me')).toEqual(state)
    expect(await store.importedRange('Me')).toEqual({ count: 2, oldest: T + 50, newest: T + 900 })
  })

  it('forgets it with the games of the player, and keeps that of the others', async () => {
    await store.addGames([game('a', T + 100, 'me'), game('b', T + 100, 'foe')])
    await store.saveImportState({ user: 'me', from: T + 50, to: T + 900, ongoing: [] })
    await store.saveImportState({ user: 'foe', from: T + 50, to: T + 900, ongoing: [] })
    await store.removeOwner('me')
    expect(await store.importState('me')).toBeNull()
    expect(await store.importState('foe')).toMatchObject({ from: T + 50, to: T + 900 })
  })

  it('hands a game over when the other player has covered its time, even with no game stored for them', async () => {
    const shared: StoredGame = { ...game('a', T + 100, 'foe'), white: { name: 'Foe' }, black: { name: 'Me' }, userColor: 'white' }
    await store.addGames([shared])
    await store.saveImportState({ user: 'me', from: T + 50, to: T + 900, ongoing: [] })
    expect(await store.removeOwner('foe')).toEqual({ removed: 0, handedOver: 1 })
    expect(await store.getGame('a')).toMatchObject({ importedFor: 'me', userColor: 'black' })
  })

  it.each(['not json', '{}', '[null, 5, {"user":"me"}, {"user":"me","from":1700000000005,"to":1700000000001,"ongoing":[]}]'])(
    'ignores a damaged setting: %s',
    async (value) => {
      await store.setSetting('importStates', value)
      expect(await store.importState('me')).toBeNull()
    },
  )

  describe('when that cannot be true', () => {
    const HOUR = 3_600_000
    const save = (from: number, to: number) => store.saveImportState({ user: 'me', from, to, ongoing: [] })

    it('goes by the newest stored game instead of a time in the future', async () => {
      await store.addGames([game('a', T + 100, 'me'), game('b', T + 300, 'me')])
      await save(T, Date.now() + 30 * HOUR)
      expect(await store.importState('me')).toEqual({ user: 'me', from: T, to: T + 300, ongoing: [] })
      await store.addGames([game('later', Date.now() + HOUR, 'me')])
      expect(await store.importState('me')).toMatchObject({ to: T + 300 })
    })

    it('cuts a time off at now when the clock here is only a little behind', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: T + 2 * HOUR })
      try {
        await save(T, T + 5 * HOUR)
        expect(await store.importState('me')).toMatchObject({ from: T, to: T + 2 * HOUR })
      } finally {
        vi.useRealTimers()
      }
    })

    it('goes by the oldest stored game instead of a time before Lichess', async () => {
      await store.addGames([game('a', T + 100, 'me')])
      await save(0, T + 500)
      expect(await store.importState('me')).toEqual({ user: 'me', from: T + 100, to: T + 500, ongoing: [] })
    })

    it('knows nothing when no game is stored', async () => {
      await save(0, T)
      expect(await store.importState('me')).toBeNull()
      expect(await store.importedRange('me')).toBeNull()
    })
  })

  it('does not take a correspondence game for the start of what was covered', async () => {
    await store.addGames([{ ...game('slow', T, 'me'), speed: 'correspondence' }, game('a', T + 100, 'me'), game('b', T + 300, 'me')])
    expect(await store.importState('me')).toMatchObject({ from: T + 100, to: T + 300 })
  })
})
