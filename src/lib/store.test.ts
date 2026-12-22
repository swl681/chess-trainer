// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDB } from 'idb'
import type { FlaggedMove, GameAnalysis, Severity } from './analysis/types'
import type { StoredGame } from './game'
import { GameStore, type LabelledMistake } from './store'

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
    await old.put('games', game('a', 100, 'testuser'))
    await old.put('games', game('b', 200, 'testuser'))
    await old.put('settings', 'TestUser', 'username')
    old.close()

    const upgraded = await GameStore.open()
    expect(await upgraded.listGames()).toEqual([game('b', 200, 'testuser'), game('a', 100, 'testuser')])
    expect(await upgraded.importedRange('testuser')).toEqual({ count: 2, newest: 200, oldest: 100 })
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
    const later = await openDB('chess-trainer', 3)
    expect(later.version).toBe(3)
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

    expect(await store.getAnalysis('b')).toEqual(analysis('b'))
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

    expect(await store.getAnalysis('a')).toEqual(second)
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
    expect(await store.getAnalysis('a')).toEqual(analysis('a'))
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
    expect(await store.addGames([lichessCopy, game('a', 100)])).toEqual({ added: 0, duplicates: 2 })

    expect(await store.getAnalysis('p')).toBeUndefined()
    expect(await store.listGameMistakes('p')).toEqual([])
    // The game waits for analysis again, first in line.
    expect(await store.listUnanalysedGames(1)).toEqual([lichessCopy])
    // A duplicate that replaced nothing keeps its analysis.
    expect(await store.getAnalysis('a')).toEqual(analysis('a'))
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
    expect(await store.getAnalysis('p')).toEqual(analysis('p'))
    expect((await store.listGameMistakes('p')).map((m) => m.id)).toEqual(['p:1'])
  })

  it('counts mistakes by label and by phase', async () => {
    expect(await store.mistakePatterns()).toEqual({
      labels: {},
      unlabelled: 0,
      phases: { opening: 0, middlegame: 0, endgame: 0 },
    })
    await store.saveAnalysis(analysis('a'), 100, [
      { ...mistake(1, 'blunder', ['hung-piece']), phase: 'opening' },
      { ...mistake(3, 'mistake', ['hung-piece', 'missed-threat']), phase: 'middlegame' },
      { ...mistake(5), phase: 'middlegame' },
    ])
    await store.saveAnalysis(analysis('b'), 200, [
      { ...mistake(2, 'blunder', ['missed-mate']), phase: 'endgame' },
      // A record from before phases were stored.
      mistake(4),
    ])

    expect(await store.mistakePatterns()).toEqual({
      labels: { 'hung-piece': 2, 'missed-threat': 1, 'missed-mate': 1 },
      unlabelled: 2,
      phases: { opening: 1, middlegame: 2, endgame: 1 },
    })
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

  it('counts a mistake whose labels this version does not know as unlabelled', async () => {
    const future = 'missed-zwischenzug' as unknown as 'hung-piece'
    await store.saveAnalysis(analysis('a'), 100, [
      mistake(1, 'blunder', [future]),
      mistake(3, 'blunder', [future, 'hung-piece']),
      mistake(5, 'blunder', ['hung-piece', 'hung-piece']),
    ])

    expect(await store.mistakePatterns()).toMatchObject({ labels: { 'hung-piece': 2 }, unlabelled: 1 })
  })

  it('deletes a setting', async () => {
    await store.setSetting('x', '1')
    await store.deleteSetting('x')
    await store.deleteSetting('never set')
    expect(await store.getSetting('x')).toBeUndefined()
  })
})
