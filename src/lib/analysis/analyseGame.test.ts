// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  fakeEngine,
  scholarsMateEvals,
  scholarsMateScript,
  storedGame,
} from '../__fixtures__/engine'
import { movesFromSan } from '../position'
import { analyseGame, DEFAULT_DEPTH, UnreadableGameError } from './analyseGame'
import { START_POSITION_CP } from './lichessEvals'

/** A short game that ends by resignation right after White hangs the queen on f5. */
const QUEEN_HUNG = 'e4 e5 Qh5 Nf6 Qxe5+ Be7 Qf5'

/** Lichess stops one position short when a game ends by resignation. */
const QUEEN_HUNG_EVALS = [{ cp: 20 }, { cp: 20 }, { cp: 0 }, { cp: 0 }, { cp: 30 }, { cp: 30 }]

describe('analyseGame with Lichess evaluations', () => {
  it('uses them and never starts the engine', async () => {
    const getEngine = vi.fn()
    const onProgress = vi.fn()
    const { analysis, mistakes } = await analyseGame(storedGame({ evals: scholarsMateEvals() }), {
      getEngine,
      onProgress,
      now: () => 1234,
    })

    expect(getEngine).not.toHaveBeenCalled()
    expect(analysis).toEqual({
      gameId: 'game0001',
      source: 'lichess',
      analysedAt: 1234,
      evals: [
        { cp: START_POSITION_CP },
        { cp: 20 },
        { cp: 25 },
        { cp: -10 },
        { cp: 0 },
        { cp: 10, best: 'g7g6' },
        { mate: 1 },
        { mate: 0 },
      ],
    })
    expect(mistakes).toHaveLength(1)
    expect(mistakes[0]).toMatchObject({
      ply: 5,
      color: 'b',
      san: 'Nf6',
      severity: 'blunder',
      allowedMate: true,
      bestMove: 'g7g6',
    })
    expect(onProgress).toHaveBeenLastCalledWith(8, 8)
  })

  it('works without an engine', async () => {
    const { analysis } = await analyseGame(storedGame({ evals: scholarsMateEvals() }))
    expect(analysis.source).toBe('lichess')
  })

  it('searches the final position when Lichess left it out', async () => {
    const moves = movesFromSan(QUEEN_HUNG)
    const engine = fakeEngine(() => ({ cp: -700, best: 'd7d6' }))
    const getEngine = vi.fn(() => engine)
    const game = storedGame({ moves: QUEEN_HUNG, result: '0-1', evals: QUEEN_HUNG_EVALS })

    const { analysis, mistakes } = await analyseGame(game, { getEngine, depth: 8 })

    expect(getEngine).toHaveBeenCalledTimes(1)
    expect(engine.calls).toEqual([{ fen: moves[6].fenAfter, depth: 8 }])
    expect(analysis.source).toBe('lichess')
    expect(analysis.depth).toBeUndefined()
    expect(analysis.evals).toHaveLength(8)
    expect(analysis.evals[7]).toEqual({ cp: -700, best: 'd7d6', depth: 8 })
    // Only the engine's evaluation shows that the last move was a blunder.
    expect(mistakes.map((mistake) => [mistake.san, mistake.severity])).toEqual([['Qf5', 'blunder']])
  })

  it('keeps the placeholder for the final position when there is no engine', async () => {
    const game = storedGame({ moves: QUEEN_HUNG, result: '0-1', evals: QUEEN_HUNG_EVALS })
    const { analysis, mistakes } = await analyseGame(game)

    expect(analysis.evals[7]).toEqual({ cp: 30 })
    expect(mistakes).toEqual([])
  })

  it('does not search a final position that Lichess evaluated or that ended the game', async () => {
    const getEngine = vi.fn()
    const full = [...QUEEN_HUNG_EVALS, { cp: -700 }]
    const hung = await analyseGame(storedGame({ moves: QUEEN_HUNG, evals: full }), { getEngine })
    // Checkmate on the board, with no Lichess entry for the mating move.
    await analyseGame(storedGame({ evals: scholarsMateEvals().slice(0, 6) }), { getEngine })

    expect(getEngine).not.toHaveBeenCalled()
    expect(hung.mistakes.map((mistake) => mistake.san)).toEqual(['Qf5'])
  })

  it('passes on a failed search of the final position', async () => {
    const engine = fakeEngine(() => {
      throw new Error('Engine worker failed')
    })
    const game = storedGame({ moves: QUEEN_HUNG, result: '0-1', evals: QUEEN_HUNG_EVALS })
    await expect(analyseGame(game, { getEngine: () => engine })).rejects.toThrow('Engine worker failed')
  })

  it('falls back to the engine when the Lichess analysis has a gap', async () => {
    const engine = fakeEngine(scholarsMateScript)
    const evals = scholarsMateEvals()
    evals[2] = {}
    const { analysis } = await analyseGame(storedGame({ evals }), { getEngine: () => engine })

    expect(analysis.source).toBe('engine')
    expect(engine.calls).toHaveLength(7)
  })
})

describe('analyseGame with the engine', () => {
  it('searches every position in order, except a final position with no legal moves', async () => {
    const engine = fakeEngine(scholarsMateScript)
    const getEngine = vi.fn(async () => engine)
    const onProgress = vi.fn()
    const game = storedGame()
    const moves = movesFromSan(game.moves)

    const { analysis, mistakes } = await analyseGame(game, { getEngine, onProgress, now: () => 99 })

    expect(getEngine).toHaveBeenCalledTimes(1)
    expect(engine.calls).toEqual(
      [moves[0].fenBefore, ...moves.slice(0, 6).map((move) => move.fenAfter)].map((fen) => ({
        fen,
        depth: DEFAULT_DEPTH,
      })),
    )
    expect(analysis).toMatchObject({ gameId: game.id, source: 'engine', depth: 10, analysedAt: 99 })
    expect(analysis.evals).toHaveLength(8)
    expect(analysis.evals[6]).toEqual({ mate: 1, best: 'h5f7', depth: 10 })
    expect(analysis.evals[7]).toEqual({ mate: 0 })
    expect(onProgress.mock.calls).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((done) => [done, 8]))
    expect(mistakes).toHaveLength(1)
    expect(mistakes[0]).toMatchObject({ ply: 5, san: 'Nf6', severity: 'blunder', allowedMate: true, bestMove: 'g7g6' })
  })

  it('searches at the depth asked for, including a final position where play could go on', async () => {
    const engine = fakeEngine()
    const { analysis } = await analyseGame(storedGame({ moves: 'e4 e5' }), { getEngine: () => engine, depth: 6 })

    expect(engine.calls.map((call) => call.depth)).toEqual([6, 6, 6])
    expect(analysis.depth).toBe(6)
    expect(analysis.evals).toHaveLength(3)
  })

  it('gives a stalemate no value without asking the engine', async () => {
    // The shortest known stalemate: 19 half-moves.
    const moves =
      'e3 a5 Qh5 Ra6 Qxa5 h5 h4 Rah6 Qxc7 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6'
    const engine = fakeEngine()
    const { analysis } = await analyseGame(storedGame({ moves, result: '1/2-1/2' }), { getEngine: () => engine })

    expect(engine.calls).toHaveLength(19)
    expect(analysis.evals).toHaveLength(20)
    expect(analysis.evals[19]).toEqual({})
  })

  it('stops with an AbortError when the signal aborts during a game', async () => {
    const controller = new AbortController()
    const engine = fakeEngine((_fen, call) => {
      if (call === 3) controller.abort()
      return { cp: 0 }
    })
    const onProgress = vi.fn()

    await expect(
      analyseGame(storedGame(), { getEngine: () => engine, signal: controller.signal, onProgress }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(engine.calls).toHaveLength(3)
    expect(onProgress).toHaveBeenCalledTimes(2)
  })

  it('does nothing when the signal is already aborted', async () => {
    const getEngine = vi.fn()
    await expect(analyseGame(storedGame(), { getEngine, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(getEngine).not.toHaveBeenCalled()
  })

  it('passes on an engine failure', async () => {
    const engine = fakeEngine((_fen, call) => {
      if (call === 2) throw new Error('Engine worker failed: out of memory')
      return { cp: 0 }
    })
    await expect(analyseGame(storedGame(), { getEngine: () => engine })).rejects.toThrow('out of memory')
  })

  it('needs an engine when there is no Lichess analysis', async () => {
    await expect(analyseGame(storedGame())).rejects.toThrow('no engine was given')
  })
})

describe('analyseGame', () => {
  /** Both sides blunder: White hangs the queen, Black does not take it. */
  const script = (fen: string) => {
    // After 3. Qf5 the queen can be taken by the bishop on c8.
    if (fen.startsWith('rnbqkb1r/pppp1ppp/5n2/4pQ2/4P3/8/PPPP1PPP/RNB1KBNR b')) return { cp: -700, best: 'd7d6' }
    return { cp: 0 }
  }
  const moves = 'e4 e5 Qh5 Nf6 Qf5 a6'

  it('flags the moves of both sides when the user colour is unknown', async () => {
    const { mistakes } = await analyseGame(storedGame({ moves }), { getEngine: () => fakeEngine(script) })
    expect(mistakes.map((mistake) => [mistake.color, mistake.san])).toEqual([
      ['w', 'Qf5'],
      ['b', 'a6'],
    ])
  })

  it('flags only the user moves when the user colour is known', async () => {
    const asWhite = await analyseGame(storedGame({ moves, userColor: 'white' }), { getEngine: () => fakeEngine(script) })
    const asBlack = await analyseGame(storedGame({ moves, userColor: 'black' }), { getEngine: () => fakeEngine(script) })

    expect(asWhite.mistakes.map((mistake) => mistake.san)).toEqual(['Qf5'])
    expect(asBlack.mistakes.map((mistake) => mistake.san)).toEqual(['a6'])
    // The evaluations cover the whole game either way.
    expect(asWhite.analysis.evals).toEqual(asBlack.analysis.evals)
  })

  it('rejects a game whose moves cannot be replayed', async () => {
    const getEngine = vi.fn()
    const broken = analyseGame(storedGame({ id: 'broken01', moves: 'e4 e5 Qh7' }), { getEngine })

    await expect(broken).rejects.toBeInstanceOf(UnreadableGameError)
    await expect(broken).rejects.toThrow('Game broken01 cannot be replayed: Illegal move "Qh7" at ply 2')
    expect(getEngine).not.toHaveBeenCalled()
  })
})

describe('analyseGame and what the engine remembers', () => {
  it('makes the engine forget earlier games once, before the first search', async () => {
    const engine = fakeEngine(scholarsMateScript)
    await engine.evaluate('other', { depth: 1 })
    await analyseGame(storedGame(), { getEngine: () => engine })
    expect(engine.newGames).toEqual([1])
  })

  it('does so too when only the final position is searched', async () => {
    const engine = fakeEngine()
    const game = storedGame({ moves: 'e4 e5 Nf3', evals: [{ cp: 20 }, { cp: 25 }] })
    await analyseGame(game, { getEngine: () => engine })
    expect(engine.newGames).toEqual([0])
    expect(engine.calls).toHaveLength(1)
  })

  it('works with an engine that has nothing to forget', async () => {
    const { newGame: _newGame, ...engine } = fakeEngine(scholarsMateScript)
    const { mistakes } = await analyseGame(storedGame(), { getEngine: () => engine })
    expect(mistakes).toHaveLength(1)
  })
})
