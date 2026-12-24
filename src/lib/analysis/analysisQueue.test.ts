// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ageAnalyses,
  fakeEngine,
  scholarsMateEvals,
  scholarsMateScript,
  storedGame,
  type FakeEngine,
} from '../__fixtures__/engine'
import { GameStore } from '../store'
import { newCard } from '../training/scheduler'
import { analyseGame } from './analyseGame'
import { EngineFailedError, runAnalysisQueue, type QueueProgress } from './analysisQueue'
import type { FlaggedMove, MistakeLabel, PositionEval } from './types'

/** Three Scholar's Mates, 7 engine searches each, newest last. */
const GAMES = [
  storedGame({ id: 'old', playedAt: 100 }),
  storedGame({ id: 'mid', playedAt: 200 }),
  storedGame({ id: 'new', playedAt: 300 }),
]

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

/** An engine factory that records the engines it made. */
function factory(script?: (fen: string, call: number, engineNumber: number) => PositionEval) {
  const engines: FakeEngine[] = []
  const createEngine = vi.fn(async () => {
    const number = engines.length + 1
    const engine = fakeEngine((fen, call) => (script ? script(fen, call, number) : scholarsMateScript(fen)))
    engines.push(engine)
    return engine
  })
  return { engines, createEngine }
}

async function analysedIds(): Promise<string[]> {
  const left = new Set((await store.listUnanalysedGames()).map((game) => game.id))
  return (await store.listGames()).map((game) => game.id).filter((id) => !left.has(id))
}

describe('runAnalysisQueue', () => {
  it('analyses every game, newest first, with one engine', async () => {
    await store.addGames(GAMES)
    const { engines, createEngine } = factory()
    const order: string[] = []
    const progress: QueueProgress[] = []

    const result = await runAnalysisQueue({
      store,
      createEngine,
      onProgress: (update) => {
        progress.push(update)
        if (update.current && !order.includes(update.current.gameId)) order.push(update.current.gameId)
      },
    })

    expect(result).toEqual({ done: 3, skipped: 0, stopped: false })
    expect(order).toEqual(['new', 'mid', 'old'])
    expect(createEngine).toHaveBeenCalledTimes(1)
    expect(engines[0].calls).toHaveLength(21)
    expect(engines[0].disposed).toBe(true)

    expect(await store.countAnalysedGames()).toBe(3)
    expect(await store.getAnalysis('mid')).toMatchObject({ source: 'engine', depth: 10 })
    expect((await store.listMistakes()).map((mistake) => [mistake.id, mistake.san, mistake.severity, mistake.labels])).toEqual([
      ['new:5', 'Nf6', 'blunder', []],
      ['mid:5', 'Nf6', 'blunder', []],
      ['old:5', 'Nf6', 'blunder', []],
    ])

    expect(progress[0]).toEqual({ done: 0, total: 3, skipped: 0, current: { gameId: 'new', position: 0, positions: 0 } })
    expect(progress).toContainEqual({ done: 1, total: 3, skipped: 0, current: { gameId: 'mid', position: 4, positions: 8 } })
    expect(progress.at(-1)).toEqual({ done: 3, total: 3, skipped: 0 })
  })

  it('searches at the depth asked for', async () => {
    await store.addGames([GAMES[0]])
    const { engines, createEngine } = factory()
    await runAnalysisQueue({ store, createEngine, depth: 6 })

    expect(new Set(engines[0].calls.map((call) => call.depth))).toEqual(new Set([6]))
    expect((await store.getAnalysis('old'))?.depth).toBe(6)
  })

  it('starts no engine when Lichess analysed every game', async () => {
    await store.addGames(GAMES.map((game) => ({ ...game, evals: scholarsMateEvals() })))
    const { createEngine } = factory()

    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 3, skipped: 0, stopped: false })
    expect(createEngine).not.toHaveBeenCalled()
    expect((await store.getAnalysis('new'))?.source).toBe('lichess')
    expect(await store.listMistakes()).toHaveLength(3)
  })

  it('starts the engine only when a game needs it', async () => {
    await store.addGames([{ ...GAMES[2], evals: scholarsMateEvals() }, GAMES[1]])
    const { engines, createEngine } = factory()
    const startedAt: number[] = []
    createEngine.mockImplementationOnce(async () => {
      startedAt.push(await store.countAnalysedGames())
      const engine = fakeEngine(scholarsMateScript)
      engines.push(engine)
      return engine
    })

    await runAnalysisQueue({ store, createEngine })
    // The newest game was already saved, from Lichess data, when the engine started.
    expect(startedAt).toEqual([1])
    expect(engines[0].calls).toHaveLength(7)
  })

  it('does nothing when no games are waiting', async () => {
    const { createEngine } = factory()
    const onProgress = vi.fn()

    expect(await runAnalysisQueue({ store, createEngine, onProgress })).toEqual({ done: 0, skipped: 0, stopped: false })
    expect(createEngine).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenLastCalledWith({ done: 0, total: 0, skipped: 0 })
  })

  it('works through more games than one batch holds', async () => {
    const many = Array.from({ length: 45 }, (_, index) =>
      storedGame({ id: `g${index}`, playedAt: index + 1, evals: scholarsMateEvals() }),
    )
    await store.addGames(many)
    const totals = new Set<number>()

    const result = await runAnalysisQueue({
      store,
      createEngine: factory().createEngine,
      onProgress: (update) => totals.add(update.total),
    })
    expect(result).toEqual({ done: 45, skipped: 0, stopped: false })
    expect(await store.listUnanalysedGames()).toEqual([])
    expect(totals).toEqual(new Set([45]))
  })

  it('keeps finished games when stopped and continues with the rest next time', async () => {
    await store.addGames(GAMES)
    const controller = new AbortController()
    // Stop in the middle of the second game.
    const first = factory((fen, call) => {
      if (call === 10) controller.abort()
      return scholarsMateScript(fen)
    })

    const stopped = await runAnalysisQueue({ store, createEngine: first.createEngine, signal: controller.signal })
    expect(stopped).toEqual({ done: 1, skipped: 0, stopped: true })
    expect(first.engines[0].disposed).toBe(true)
    expect(await analysedIds()).toEqual(['new'])
    // Nothing of the game in progress was saved.
    expect(await store.listGameMistakes('mid')).toEqual([])
    const savedAt = (await store.getAnalysis('new'))?.analysedAt

    const second = factory()
    const progress: QueueProgress[] = []
    const resumed = await runAnalysisQueue({
      store,
      createEngine: second.createEngine,
      onProgress: (update) => progress.push(update),
    })
    expect(resumed).toEqual({ done: 2, skipped: 0, stopped: false })
    expect(progress[0]).toEqual({ done: 0, total: 2, skipped: 0, current: { gameId: 'mid', position: 0, positions: 0 } })
    // Only the two games that were left were searched, each from its start.
    expect(second.engines[0].calls).toHaveLength(14)
    expect((await store.getAnalysis('new'))?.analysedAt).toBe(savedAt)
    expect(await store.countAnalysedGames()).toBe(3)
    expect(await store.listMistakes()).toHaveLength(3)
  })

  it('does nothing when the signal is already aborted', async () => {
    await store.addGames(GAMES)
    const { createEngine } = factory()

    const result = await runAnalysisQueue({ store, createEngine, signal: AbortSignal.abort() })
    expect(result.done).toBe(0)
    expect(createEngine).not.toHaveBeenCalled()
    expect(await store.countAnalysedGames()).toBe(0)
  })

  it('reports a stop while the engine is starting', async () => {
    await store.addGames(GAMES)
    const controller = new AbortController()
    const createEngine = vi.fn(async () => {
      controller.abort()
      return fakeEngine()
    })

    expect(await runAnalysisQueue({ store, createEngine, signal: controller.signal })).toEqual({
      done: 0,
      skipped: 0,
      stopped: true,
    })
  })

  it('starts a new engine once when the engine fails, and analyses that game again', async () => {
    await store.addGames(GAMES)
    // The first engine dies in the middle of the second game.
    const { engines, createEngine } = factory((fen, call, engineNumber) => {
      if (engineNumber === 1 && call === 10) throw new Error('Engine worker failed: out of memory')
      return scholarsMateScript(fen)
    })

    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 3, skipped: 0, stopped: false })
    expect(createEngine).toHaveBeenCalledTimes(2)
    expect(engines[0].disposed).toBe(true)
    expect(engines[0].calls).toHaveLength(10)
    // The second engine redid the failed game from its start and did the last one.
    expect(engines[1].calls).toHaveLength(14)
    expect(engines[1].disposed).toBe(true)
    expect(await store.countAnalysedGames()).toBe(3)
    expect(await store.listMistakes()).toHaveLength(3)
  })

  it('allows one new engine per game, not one per run', async () => {
    await store.addGames(GAMES)
    // The first two engines each die on their tenth search, in different games.
    const { createEngine } = factory((fen, call, engineNumber) => {
      if (engineNumber <= 2 && call === 10) throw new Error('Engine worker failed')
      return scholarsMateScript(fen)
    })

    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 3, skipped: 0, stopped: false })
    expect(createEngine).toHaveBeenCalledTimes(3)
  })

  it('gives up on a game the engine fails on twice, and goes on with the next', async () => {
    await store.addGames(GAMES)
    // The second game kills the first engine and then its replacement.
    const { engines, createEngine } = factory((fen, call, engineNumber) => {
      if (engineNumber === 1 && call === 10) throw new Error('Engine worker failed: out of memory')
      if (engineNumber === 2 && call === 2) throw new Error('Engine worker failed: still out of memory')
      return scholarsMateScript(fen)
    })

    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 3, skipped: 1, stopped: false })
    // A third engine passed the check on the starting position and did the last game.
    expect(createEngine).toHaveBeenCalledTimes(3)
    expect(engines[2].calls[0]).toEqual({ fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', depth: 1 })
    expect(engines[2].calls).toHaveLength(8)
    expect(engines.every((engine) => engine.disposed)).toBe(true)

    expect(await store.getAnalysis('mid')).toMatchObject({
      evals: [],
      error: 'The engine failed twice on this game: Engine worker failed: still out of memory',
    })
    expect(await store.listGameMistakes('mid')).toEqual([])
    expect((await store.getAnalysis('new'))?.error).toBeUndefined()
    expect((await store.getAnalysis('old'))?.error).toBeUndefined()
    expect(await store.countAnalysedGames()).toBe(3)
    expect(await store.countFailedAnalyses()).toBe(1)

    // The game is not tried again on the next run.
    const second = factory()
    expect(await runAnalysisQueue({ store, createEngine: second.createEngine })).toEqual({
      done: 0,
      skipped: 0,
      stopped: false,
    })
    expect(second.createEngine).not.toHaveBeenCalled()
  })

  it('stops without marking any game when the engine cannot search at all', async () => {
    await store.addGames(GAMES)
    const { engines, createEngine } = factory(() => {
      throw new Error('Engine worker failed: out of memory')
    })

    const run = runAnalysisQueue({ store, createEngine })
    await expect(run).rejects.toBeInstanceOf(EngineFailedError)
    await expect(run).rejects.toMatchObject({
      phase: 'search',
      message: 'The chess engine is not working: Engine worker failed: out of memory',
    })
    // Two tries at the newest game, then the check on the starting position.
    expect(createEngine).toHaveBeenCalledTimes(3)
    expect(engines.every((engine) => engine.disposed)).toBe(true)
    // Every game is still waiting for the next run.
    expect(await store.countAnalysedGames()).toBe(0)
    expect((await store.listUnanalysedGames()).map((game) => game.id)).toEqual(['new', 'mid', 'old'])
  })

  it('stops without marking any game when the engine cannot be started', async () => {
    await store.addGames(GAMES)
    const createEngine = vi.fn(async (): Promise<FakeEngine> => {
      throw new Error('Engine did not start in time')
    })

    const run = runAnalysisQueue({ store, createEngine })
    await expect(run).rejects.toBeInstanceOf(EngineFailedError)
    await expect(run).rejects.toMatchObject({
      phase: 'start',
      message: 'The chess engine could not be started: Engine did not start in time',
    })
    expect(createEngine).toHaveBeenCalledTimes(2)
    expect(await store.countAnalysedGames()).toBe(0)
  })

  it('stops when the engine cannot be started again after two failed searches', async () => {
    await store.addGames(GAMES)
    const { createEngine } = factory(() => {
      throw new Error('Engine worker failed')
    })
    createEngine.mockImplementationOnce(createEngine.getMockImplementation()!)
    createEngine.mockImplementationOnce(createEngine.getMockImplementation()!)
    createEngine.mockRejectedValueOnce(new Error('Engine did not start in time'))

    await expect(runAnalysisQueue({ store, createEngine })).rejects.toMatchObject({ phase: 'start' })
    expect(await store.countAnalysedGames()).toBe(0)
  })

  it('stops quietly when aborted during the check of a new engine', async () => {
    await store.addGames(GAMES)
    const controller = new AbortController()
    const { createEngine } = factory((fen, _call, engineNumber) => {
      if (engineNumber < 3) throw new Error('Engine worker failed')
      controller.abort()
      return scholarsMateScript(fen)
    })

    expect(await runAnalysisQueue({ store, createEngine, signal: controller.signal })).toEqual({
      done: 0,
      skipped: 0,
      stopped: true,
    })
    expect(await store.countAnalysedGames()).toBe(0)
  })

  it('skips a game whose moves cannot be replayed and does not try it again', async () => {
    await store.addGames([GAMES[0], storedGame({ id: 'broken', playedAt: 250, moves: 'e4 e5 Qh7' }), GAMES[2]])
    const first = factory()

    expect(await runAnalysisQueue({ store, createEngine: first.createEngine })).toEqual({
      done: 3,
      skipped: 1,
      stopped: false,
    })
    // The broken game cost no engine restart and did not stop the game after it.
    expect(first.createEngine).toHaveBeenCalledTimes(1)
    expect(first.engines[0].calls).toHaveLength(14)
    expect(await store.getAnalysis('broken')).toMatchObject({
      gameId: 'broken',
      evals: [],
      error: 'Game broken cannot be replayed: Illegal move "Qh7" at ply 2',
    })
    expect(await store.countAnalysedGames()).toBe(3)
    expect(await store.countFailedAnalyses()).toBe(1)
    expect(await store.listGameMistakes('broken')).toEqual([])

    const second = factory()
    const onProgress = vi.fn()
    expect(await runAnalysisQueue({ store, createEngine: second.createEngine, onProgress })).toEqual({
      done: 0,
      skipped: 0,
      stopped: false,
    })
    expect(second.createEngine).not.toHaveBeenCalled()
    expect(onProgress.mock.calls.some(([update]) => update.current !== undefined)).toBe(false)
  })

  it('stores the labels the classifier gives each mistake', async () => {
    await store.addGames([GAMES[0], GAMES[1]])
    const seen: FlaggedMove[] = []
    const classify = (flagged: FlaggedMove): MistakeLabel[] => {
      seen.push(flagged)
      if (seen.length === 1) throw new Error('classifier bug')
      return ['allowed-mate', 'missed-threat']
    }

    await runAnalysisQueue({ store, createEngine: factory().createEngine, classify })

    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatchObject({ ply: 5, san: 'Nf6', severity: 'blunder' })
    // A move the classifier fails on is stored without labels.
    expect((await store.listGameMistakes('mid'))[0].labels).toEqual([])
    expect((await store.listGameMistakes('old'))[0].labels).toEqual(['allowed-mate', 'missed-threat'])
  })

  it('stores the game phase and the clock with each mistake', async () => {
    await store.addGames([
      storedGame({ id: 'pgn', playedAt: 100 }),
      storedGame({
        id: 'lichess',
        playedAt: 200,
        division: { middle: 4 },
        clocks: [6000, 6000, 5900, 5800, 5700, 5432, 5600],
      }),
    ])
    await runAnalysisQueue({ store, createEngine: factory().createEngine })

    const [fromPgn] = await store.listGameMistakes('pgn')
    expect(fromPgn.phase).toBe('opening')
    expect(fromPgn).not.toHaveProperty('clockSeconds')
    expect((await store.listGameMistakes('lichess'))[0]).toMatchObject({ phase: 'middlegame', clockSeconds: 54.32 })
  })

  it('saves nothing of a game when stopped while its mistakes are classified', async () => {
    await store.addGames(GAMES)
    const controller = new AbortController()
    let calls = 0
    // The second game's mistake is being classified when the user stops.
    const classify = (): MistakeLabel[] => {
      if (++calls === 2) controller.abort()
      return ['hung-piece']
    }

    const result = await runAnalysisQueue({ store, createEngine: factory().createEngine, classify, signal: controller.signal })
    expect(result).toEqual({ done: 1, skipped: 0, stopped: true })
    expect(await analysedIds()).toEqual(['new'])
    expect(await store.getAnalysis('mid')).toBeUndefined()
    expect(await store.listGameMistakes('mid')).toEqual([])
  })

  it('flags only the user moves when the user colour is known', async () => {
    await store.addGames([
      storedGame({ id: 'white', playedAt: 100, userColor: 'white' }),
      storedGame({ id: 'black', playedAt: 200, userColor: 'black' }),
    ])
    await runAnalysisQueue({ store, createEngine: factory().createEngine })

    expect(await store.listGameMistakes('white')).toEqual([])
    expect((await store.listGameMistakes('black')).map((mistake) => mistake.san)).toEqual(['Nf6'])
  })

  it('passes on a storage error and leaves the game for the next run', async () => {
    await store.addGames(GAMES)
    const { engines, createEngine } = factory()
    vi.spyOn(store, 'saveAnalysis').mockRejectedValueOnce(new DOMException('Full', 'QuotaExceededError'))

    await expect(runAnalysisQueue({ store, createEngine })).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(engines[0].disposed).toBe(true)
    expect(await store.countAnalysedGames()).toBe(0)
  })

  it('does not save or count games that are removed while the run is going', async () => {
    await store.addGames(GAMES.map((game) => ({ ...game, importedFor: 'wrong' })))
    await store.addGames([storedGame({ id: 'kept', playedAt: 1, importedFor: 'right' })])
    let removed = false
    const { engines, createEngine } = factory()
    const result = await runAnalysisQueue({
      store,
      createEngine: async () => {
        await createEngine()
        const engine = fakeEngine(async (fen, call) => {
          // In the middle of the second game.
          if (call === 10 && !removed) {
            removed = true
            await store.removeOwner('wrong')
          }
          return scholarsMateScript(fen)
        })
        engines.push(engine)
        return engine
      },
    })

    expect(result).toEqual({ done: 2, skipped: 0, stopped: false })
    expect((await store.listKeys()).analysed).toEqual(['kept'])
    expect((await store.listMistakes()).map((mistake) => mistake.gameId)).toEqual(['kept'])
    // Two whole games and the one that was removed under way, not the third removed game.
    expect(engines[1].calls).toHaveLength(21)
  })

  it('analyses the new copy when a game is replaced while it is analysed', async () => {
    await store.addGames([{ ...GAMES[0], source: 'pgn' }])
    const { createEngine } = factory()
    let replaced = false
    const progress: QueueProgress[] = []
    const result = await runAnalysisQueue({
      store,
      createEngine,
      onProgress: (update) => {
        progress.push(update)
        if (update.current?.position !== 3 || replaced) return
        replaced = true
        void store.addGames([{ ...GAMES[0], userColor: 'black', evals: scholarsMateEvals() }])
      },
    })
    expect(result).toEqual({ done: 1, skipped: 0, stopped: false })
    expect(progress.at(-1)).toEqual({ done: 1, total: 1, skipped: 0 })
    expect(await store.getAnalysis('old')).toMatchObject({ source: 'lichess' })
  })

  it('does not count a removed game as one that could not be analysed', async () => {
    await store.addGames([storedGame({ id: 'broken', moves: 'e4 Qh7', importedFor: 'wrong' })])
    const result = await runAnalysisQueue({
      store,
      createEngine: factory().createEngine,
      onProgress: (update) => {
        if (update.current) void store.removeOwner('wrong')
      },
    })
    expect(result).toEqual({ done: 0, skipped: 0, stopped: false })
    expect(await store.countAnalysedGames()).toBe(0)
  })
})

describe('runAnalysisQueue with analyses made by earlier rules', () => {
  it('starts every game with an engine that has forgotten the others', async () => {
    await store.addGames(GAMES)
    const { engines, createEngine } = factory()
    await runAnalysisQueue({ store, createEngine })
    expect(engines).toHaveLength(1)
    expect(engines[0].newGames).toEqual([0, 7, 14])
  })

  it('checks those games again after the games that have no analysis, and counts them all', async () => {
    await store.addGames(GAMES.slice(1))
    await runAnalysisQueue({ store, createEngine: factory().createEngine })
    await ageAnalyses()
    await store.addGames([GAMES[0]])
    expect(await store.countOutdatedAnalyses()).toBe(2)

    const order: string[] = []
    const totals = new Set<number>()
    const result = await runAnalysisQueue({
      store,
      createEngine: factory().createEngine,
      onProgress: ({ total, current }) => {
        totals.add(total)
        if (current && order.at(-1) !== current.gameId) order.push(current.gameId)
      },
    })

    expect(order).toEqual(['old', 'new', 'mid'])
    expect([...totals]).toEqual([3])
    expect(result).toEqual({ done: 3, skipped: 0, stopped: false })
    expect(await store.countOutdatedAnalyses()).toBe(0)
  })

  it('counts games to check again beyond the batch that is read at a time', async () => {
    const evals = scholarsMateEvals()
    await store.addGames(Array.from({ length: 25 }, (_, index) => storedGame({ id: `g${index}`, playedAt: index, evals })))
    const { createEngine } = factory()
    await runAnalysisQueue({ store, createEngine })
    await ageAnalyses()
    const totals = new Set<number>()
    await runAnalysisQueue({ store, createEngine, onProgress: ({ total }) => totals.add(total) })
    expect([...totals]).toEqual([25])
  })

  it('tries a game that failed once more, and only once', async () => {
    await store.addGames([GAMES[0], storedGame({ id: 'broken', playedAt: 250, moves: 'e4 e5 Qh7' })])
    for (const id of ['old', 'broken']) {
      await store.saveAnalysis({ gameId: id, source: 'engine', evals: [], analysedAt: 1, error: 'broken' }, 0, [])
    }
    await ageAnalyses()

    const { createEngine } = factory()
    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 2, skipped: 1, stopped: false })
    expect((await store.getAnalysis('old'))?.error).toBeUndefined()
    expect(await store.listGameMistakes('old')).toHaveLength(1)
    expect((await store.getAnalysis('broken'))?.error).toContain('cannot be replayed')
    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 0, skipped: 0, stopped: false })
  })

  it.each([
    ['white', [6]],
    ['black', [5]],
    [undefined, [5, 6]],
  ] as const)('keeps only the mistakes of the side that is known, %s, when the new analysis fails', async (side, plies) => {
    await store.addGames([{ ...GAMES[0], userColor: side }])
    // Made while the side was unknown, so the moves of both players are flagged.
    const { analysis, mistakes } = await analyseGame(GAMES[0], { getEngine: () => fakeEngine(scholarsMateScript) })
    const theirs = { ...mistakes[0], ply: 6, color: 'w' as const }
    await store.saveAnalysis(analysis, 0, [mistakes[0], theirs].map((mistake) => ({ ...mistake, labels: [] })))
    await ageAnalyses()

    const { createEngine } = factory((_fen, _call, engineNumber) => {
      if (engineNumber < 3) throw new Error('Engine worker failed')
      return { cp: 0 }
    })
    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 1, skipped: 1, stopped: false })
    expect((await store.listGameMistakes('old')).map((mistake) => mistake.ply)).toEqual(plies)
    expect((await store.getAnalysis('old'))?.error).toBeUndefined()
  })

  it('keeps the earlier analysis and the cards of a game that cannot be checked again', async () => {
    await store.addGames([GAMES[0]])
    await runAnalysisQueue({ store, createEngine: factory().createEngine })
    const earlier = await store.getAnalysis('old')
    const mistakes = await store.listGameMistakes('old')
    const card = { ...newCard({ id: 'find-better-move:old:5', kind: 'find-better-move', gameId: 'old', ply: 5 }, 1), reviews: 3 }
    await store.putCards([card])
    await ageAnalyses()

    // Two engines fail on the game, and a third one works.
    const { createEngine } = factory((_fen, _call, engineNumber) => {
      if (engineNumber < 3) throw new Error('Engine worker failed')
      return { cp: 0 }
    })
    expect(await runAnalysisQueue({ store, createEngine })).toEqual({ done: 1, skipped: 1, stopped: false })

    expect(await store.getAnalysis('old')).toEqual(earlier)
    expect(await store.listGameMistakes('old')).toEqual(mistakes)
    expect(await store.listCards()).toEqual([card])
    expect(await store.listUnanalysedGames()).toEqual([])
  })
})
