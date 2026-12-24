// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { BEFORE_MATE_FEN, fakeEngine, hangingEngine } from '../__fixtures__/engine'
import type { PositionEval } from '../analysis/types'
import { winChanceFromCp } from '../analysis/winChance'
import { scandinavian, scholars, scotch } from './drillFixtures'
import { buildDrills, validateDrill } from './drills'
import { JUDGE_DEPTH, JUDGE_MARGIN, judgeFindBetterMove, judgeSafeOrBlunder, judgeSpotThreat } from './judge'
import type { Drill, FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill } from './types'

function drillsOf(fixture: ReturnType<typeof scandinavian>): Drill[] {
  return buildDrills(fixture.game, fixture.analysis, fixture.mistakes)
}

function pick<K extends Drill['kind']>(drills: Drill[], kind: K, ply: number): Extract<Drill, { kind: K }> {
  const drill = drills.find((candidate) => candidate.kind === kind && candidate.ply === ply)
  if (!drill) throw new Error(`No ${kind} drill at ply ${ply}`)
  return drill as Extract<Drill, { kind: K }>
}

/** The position after a move given in UCI. */
function after(fen: string, uci: string): string {
  const chess = new Chess(fen)
  chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
  return chess.fen()
}

/** An engine that knows the positions after the given moves and fails on any other. */
function scripted(fen: string, evals: Record<string, PositionEval>) {
  const byFen = new Map(Object.entries(evals).map(([uci, evaluation]) => [after(fen, uci), evaluation]))
  return fakeEngine((asked) => {
    const evaluation = byFen.get(asked)
    if (!evaluation) throw new Error(`Unexpected position: ${asked}`)
    return evaluation
  })
}

// White to move: 11. Bf4 was played, castling long is best.
const white: FindBetterMoveDrill = pick(drillsOf(scandinavian()), 'find-better-move', 20)
// Black to move: 3... Nf6 was played, g6 is best.
const black: FindBetterMoveDrill = pick(drillsOf(scholars()), 'find-better-move', 5)
// White to move with Qxf7# on the board, and a best move that is not the mate.
const withMate: FindBetterMoveDrill = {
  kind: 'find-better-move',
  id: 'find-better-move:scholar1:6',
  gameId: 'scholar1',
  ply: 6,
  orientation: 'white',
  labels: ['missed-mate'],
  fen: BEFORE_MATE_FEN,
  playedUci: 'g1f3',
  playedSan: 'Nf3',
  bestUci: 'c4f7',
}

describe('judgeFindBetterMove', () => {
  it('uses drills that are valid', () => {
    for (const drill of [white, black, withMate]) expect(validateDrill(drill)).toBeNull()
    expect(JUDGE_DEPTH).toBe(10)
    expect(JUDGE_MARGIN).toBe(0.05)
  })

  it('accepts the best move at once, without the engine', async () => {
    const engine = fakeEngine()
    expect(await judgeFindBetterMove(white, 'e1c1', engine)).toEqual({ correct: true, message: 'Correct.' })
    expect(await judgeFindBetterMove(black, 'g7g6')).toEqual({ correct: true, message: 'Correct.' })
    expect(engine.calls).toEqual([])
  })

  it('rejects the move played in the game and says so, without the engine', async () => {
    const engine = fakeEngine()
    expect(await judgeFindBetterMove(white, 'd2f4', engine)).toEqual({
      correct: false,
      message: 'That is the move you played in the game. The best move was O-O-O.',
      showUci: 'e1c1',
    })
    expect(await judgeFindBetterMove(black, 'g8f6')).toEqual({
      correct: false,
      message: 'That is the move you played in the game. The best move was g6.',
      showUci: 'g7g6',
    })
    expect(engine.calls).toEqual([])
  })

  it('accepts only the best move when there is no engine', async () => {
    expect(await judgeFindBetterMove(white, 'd2e3')).toEqual({
      correct: false,
      message: 'Not quite. The best move was O-O-O.',
      showUci: 'e1c1',
    })
  })

  it('rejects a move that is not legal', async () => {
    const engine = fakeEngine()
    for (const attempt of ['d2d5', 'e1b1', 'a1e1', 'nonsense', '']) {
      expect(await judgeFindBetterMove(white, attempt, engine)).toEqual({
        correct: false,
        message: 'That is not a legal move. The best move was O-O-O.',
        showUci: 'e1c1',
      })
    }
    expect(engine.calls).toEqual([])
  })

  it('reads castling written as king takes rook', async () => {
    // Castling long is the best move here.
    expect(await judgeFindBetterMove(white, 'e1a1')).toEqual({ correct: true, message: 'Correct.' })
    // Castling short is legal too, and is judged like any other move.
    expect(await judgeFindBetterMove(white, 'e1h1')).toEqual({
      correct: false,
      message: 'Not quite. The best move was O-O-O.',
      showUci: 'e1c1',
    })
    const engine = scripted(white.fen, { e1g1: { cp: 20 }, e1c1: { cp: 20 } })
    expect((await judgeFindBetterMove(white, 'e1h1', engine)).correct).toBe(true)
    // A drill where castling was the move played in the game.
    const castled: FindBetterMoveDrill = { ...white, playedUci: 'e1g1', playedSan: 'O-O', bestUci: 'd2e3' }
    expect(validateDrill(castled)).toBeNull()
    expect((await judgeFindBetterMove(castled, 'e1h1')).message).toBe(
      'That is the move you played in the game. The best move was Be3.',
    )
  })

  it('rejects a move that allows mate when the best move does not, whatever the winning chance', async () => {
    // Black is lost after the best move too, so the winning chance is 0 either way.
    const judge = (drill: FindBetterMoveDrill, attempt: string, best: PositionEval, tried: PositionEval) =>
      judgeFindBetterMove(drill, attempt, scripted(drill.fen, { [attempt]: tried, [drill.bestUci]: best }))
    expect(await judge(black, 'd7d6', { cp: 1000 }, { mate: 1 })).toMatchObject({
      correct: false,
      message: 'That allows mate. The best move was g6.',
      showUci: 'g7g6',
    })
    expect(await judge(white, 'd2e3', { cp: -1000 }, { mate: -1 })).toMatchObject({
      correct: false,
      message: 'That allows mate. The best move was O-O-O.',
      showUci: 'e1c1',
    })
    // When the best move is mated as well, a slower or faster mate makes no difference.
    expect((await judge(black, 'd7d6', { mate: 5 }, { mate: 1 })).correct).toBe(true)
    expect((await judge(white, 'd2e3', { mate: -5 }, { mate: -1 })).correct).toBe(true)
    // A mate for the user is not a mate allowed.
    expect((await judge(black, 'd7d6', { cp: -1000 }, { mate: -1 })).correct).toBe(true)
    expect((await judge(white, 'd2e3', { cp: 1000 }, { mate: 1 })).correct).toBe(true)
  })

  // The same positions with a best move that gives check: the queen takes on e6, the queen goes to h4.
  const whiteCheck: FindBetterMoveDrill = { ...white, bestUci: 'e2e6' }
  const blackCheck: FindBetterMoveDrill = {
    kind: 'find-better-move',
    id: 'find-better-move:bcheck01:3',
    gameId: 'bcheck01',
    ply: 3,
    orientation: 'black',
    labels: ['missed-mate'],
    fen: 'rnbqkbnr/pppp1ppp/8/4p3/5P2/P7/1PPPP1PP/RNBQKBNR b KQkq - 0 2',
    playedUci: 'a7a6',
    playedSan: 'a6',
    bestUci: 'd8h4',
  }

  it('rejects a move that gives up a mate in two that starts with a check, whatever the winning chance', async () => {
    for (const drill of [whiteCheck, blackCheck]) expect(validateDrill(drill)).toBeNull()
    const judge = (drill: FindBetterMoveDrill, attempt: string, best: PositionEval, tried: PositionEval) =>
      judgeFindBetterMove(drill, attempt, scripted(drill.fen, { [attempt]: tried, [drill.bestUci]: best }))
    // One more move to mate after the best move: a mate in two from the drill's position.
    expect(await judge(blackCheck, 'd7d6', { mate: -1 }, { cp: -900 })).toMatchObject({
      correct: false,
      message: 'That lets the mate slip. The best move was Qh4+.',
      showUci: 'd8h4',
    })
    expect(await judge(whiteCheck, 'd2e3', { mate: 1 }, { cp: 900 })).toMatchObject({
      correct: false,
      message: 'That lets the mate slip. The best move was Qxe6+.',
      showUci: 'e2e6',
    })
    // A slower mate is still a mate.
    expect((await judge(blackCheck, 'd7d6', { mate: -1 }, { mate: -6 })).correct).toBe(true)
    expect((await judge(whiteCheck, 'd2e3', { mate: 1 }, { mate: 6 })).correct).toBe(true)
    // A mate in three is too long, also when it starts with a check.
    expect((await judge(blackCheck, 'd7d6', { mate: -2 }, { cp: -900 })).correct).toBe(true)
    expect((await judge(whiteCheck, 'd2e3', { mate: 2 }, { cp: 900 })).correct).toBe(true)
  })

  it('accepts another crushing move next to a mate in two that starts quietly', async () => {
    const judge = (drill: FindBetterMoveDrill, attempt: string, best: PositionEval, tried: PositionEval) =>
      judgeFindBetterMove(drill, attempt, scripted(drill.fen, { [attempt]: tried, [drill.bestUci]: best }))
    // Castling long and g6 give no check. No drill is built for such a mate, and no move is refused for it.
    expect(await judge(white, 'd2e3', { mate: 1 }, { cp: 900 })).toMatchObject({
      correct: true,
      message: "Good, that also works. The engine's choice was O-O-O.",
    })
    expect(await judge(black, 'd7d6', { mate: -1 }, { cp: -900 })).toMatchObject({
      correct: true,
      message: "Good, that also works. The engine's choice was g6.",
    })
    expect((await judge(white, 'd2e3', { mate: 1 }, { cp: 200 })).message).toBe('Not quite. The best move was O-O-O.')
    expect((await judge(black, 'd7d6', { mate: -1 }, { cp: -200 })).message).toBe('Not quite. The best move was g6.')
  })

  it('accepts another crushing move next to a longer forced mate', async () => {
    const judge = (drill: FindBetterMoveDrill, attempt: string, best: PositionEval, tried: PositionEval) =>
      judgeFindBetterMove(drill, attempt, scripted(drill.fen, { [attempt]: tried, [drill.bestUci]: best }))
    // Two or more moves to mate after the best move: a mate in three or more.
    for (const mate of [2, 3, 9]) {
      expect(await judge(white, 'd2e3', { mate }, { cp: 900 })).toMatchObject({
        correct: true,
        message: "Good, that also works. The engine's choice was O-O-O.",
      })
      expect(await judge(black, 'd7d6', { mate: -mate }, { cp: -900 })).toMatchObject({
        correct: true,
        message: "Good, that also works. The engine's choice was g6.",
      })
      // A move that throws most of the win away is still wrong, by the margin and without the mate message.
      expect(await judge(white, 'd2e3', { mate }, { cp: 200 })).toMatchObject({
        correct: false,
        message: 'Not quite. The best move was O-O-O.',
        showUci: 'e1c1',
      })
      expect(await judge(black, 'd7d6', { mate: -mate }, { cp: -200 })).toMatchObject({
        correct: false,
        message: 'Not quite. The best move was g6.',
        showUci: 'g7g6',
      })
      // Allowing mate stays wrong whatever the best move had.
      expect((await judge(white, 'd2e3', { mate }, { mate: -4 })).message).toBe(
        'That allows mate. The best move was O-O-O.',
      )
      expect((await judge(black, 'd7d6', { mate: -mate }, { mate: 4 })).message).toBe(
        'That allows mate. The best move was g6.',
      )
    }
  })

  it('rejects a move that stalemates when the best move wins, without searching the stalemate', async () => {
    // Qg6 leaves the black king without a move. Qd4+ keeps the win.
    const drill: FindBetterMoveDrill = {
      kind: 'find-better-move',
      id: 'find-better-move:endgame1:78',
      gameId: 'endgame1',
      ply: 78,
      orientation: 'white',
      labels: [],
      fen: '7k/8/4K3/8/6Q1/8/8/8 w - - 0 40',
      playedUci: 'g4a4',
      playedSan: 'Qa4',
      bestUci: 'g4d4',
    }
    expect(validateDrill(drill)).toBeNull()
    expect(new Chess(after(drill.fen, 'g4g6')).isStalemate()).toBe(true)
    const engine = scripted(drill.fen, { g4d4: { cp: 900 } })
    expect(await judgeFindBetterMove(drill, 'g4g6', engine)).toMatchObject({
      correct: false,
      message: 'Not quite. The best move was Qd4+.',
      showUci: 'g4d4',
    })
    expect(engine.calls).toEqual([{ fen: after(drill.fen, 'g4d4'), depth: 10 }])
    // And it is as good as the best move when that only draws.
    const drawn = scripted(drill.fen, { g4d4: { cp: 0 } })
    expect((await judgeFindBetterMove(drill, 'g4g6', drawn)).correct).toBe(true)
  })

  it('always accepts checkmate', async () => {
    const expected = { correct: true, message: 'Correct, that is checkmate.' }
    expect(await judgeFindBetterMove(withMate, 'h5f7')).toEqual(expected)
    const engine = fakeEngine(() => ({ cp: -900 }))
    expect(await judgeFindBetterMove(withMate, 'h5f7', engine)).toEqual(expected)
    expect(engine.calls).toEqual([])
  })

  it('searches the position after the attempt and after the best move at the given depth', async () => {
    const engine = scripted(white.fen, { d2e3: { cp: 20 }, e1c1: { cp: 20 } })
    await judgeFindBetterMove(white, 'd2e3', engine)
    expect(engine.calls).toEqual([
      { fen: after(white.fen, 'd2e3'), depth: 10 },
      { fen: after(white.fen, 'e1c1'), depth: 10 },
    ])
    const deeper = scripted(white.fen, { d2e3: { cp: 20 }, e1c1: { cp: 20 } })
    await judgeFindBetterMove(white, 'd2e3', deeper, { depth: 14 })
    expect(deeper.calls.map((call) => call.depth)).toEqual([14, 14])
  })

  it('passes on what the engine found, for the explanation', async () => {
    const attempt = { cp: -400, best: 'd8d7', pv: ['d8d7'] }
    const best = { cp: 20 }
    const engine = scripted(white.fen, { d2e3: attempt, e1c1: best })
    expect((await judgeFindBetterMove(white, 'd2e3', engine)).searched).toMatchObject({ attempt, best })
    expect((await judgeFindBetterMove(white, 'd2e3')).searched).toBeUndefined()
  })

  it('judges another move by the winning chance of White when the user is White', async () => {
    const judge = (attemptCp: number) =>
      judgeFindBetterMove(white, 'd2e3', scripted(white.fen, { d2e3: { cp: attemptCp }, e1c1: { cp: 20 } }))
    const good = { correct: true, message: "Good, that also works. The engine's choice was O-O-O." }
    const bad = { correct: false, message: 'Not quite. The best move was O-O-O.', showUci: 'e1c1' }
    expect(await judge(20)).toMatchObject(good)
    expect(await judge(0)).toMatchObject(good)
    expect(await judge(400)).toMatchObject(good)
    expect(await judge(-400)).toMatchObject(bad)
    expect(await judge(-100)).toMatchObject(bad)
  })

  it('judges another move by the winning chance of Black when the user is Black', async () => {
    // Evaluations are from White's point of view: higher is worse for Black.
    const judge = (attemptCp: number) =>
      judgeFindBetterMove(black, 'd8e7', scripted(black.fen, { d8e7: { cp: attemptCp }, g7g6: { cp: 10 } }))
    const good = { correct: true, message: "Good, that also works. The engine's choice was g6." }
    const bad = { correct: false, message: 'Not quite. The best move was g6.', showUci: 'g7g6' }
    expect(await judge(10)).toMatchObject(good)
    expect(await judge(30)).toMatchObject(good)
    expect(await judge(-400)).toMatchObject(good)
    expect(await judge(400)).toMatchObject(bad)
    expect(await judge(120)).toMatchObject(bad)
  })

  it('reads mates for the right side', async () => {
    const judge = (drill: FindBetterMoveDrill, attempt: string, evaluation: PositionEval) =>
      judgeFindBetterMove(
        drill,
        attempt,
        scripted(drill.fen, { [attempt]: evaluation, [drill.bestUci]: { cp: 0 } }),
      ).then((result) => result.correct)
    // A positive mate is White's.
    expect(await judge(white, 'd2e3', { mate: 3 })).toBe(true)
    expect(await judge(white, 'd2e3', { mate: -3 })).toBe(false)
    expect(await judge(black, 'd8e7', { mate: -3 })).toBe(true)
    expect(await judge(black, 'd8e7', { mate: 3 })).toBe(false)
  })

  it('accepts a loss below the margin and rejects a loss equal to it', async () => {
    const loss = winChanceFromCp(20) - winChanceFromCp(-10)
    expect(loss).toBeGreaterThan(0)
    expect(loss).toBeLessThan(JUDGE_MARGIN)
    const judge = (margin: number) =>
      judgeFindBetterMove(white, 'd2e3', scripted(white.fen, { d2e3: { cp: -10 }, e1c1: { cp: 20 } }), { margin })
    expect((await judge(loss)).correct).toBe(false)
    expect((await judge(loss + 1e-9)).correct).toBe(true)
    expect((await judge(loss - 1e-9)).correct).toBe(false)
    // The same for Black, where the loss is a rise of the evaluation.
    const judgeBlack = (margin: number) =>
      judgeFindBetterMove(black, 'd8e7', scripted(black.fen, { d8e7: { cp: 20 }, g7g6: { cp: -10 } }), { margin })
    expect((await judgeBlack(loss)).correct).toBe(false)
    expect((await judgeBlack(loss + 1e-9)).correct).toBe(true)
  })

  it('uses a default margin of 0.05 of winning chance', async () => {
    const judge = (attemptCp: number) =>
      judgeFindBetterMove(white, 'd2e3', scripted(white.fen, { d2e3: { cp: attemptCp }, e1c1: { cp: 0 } }))
    // From an equal position 54 centipawns cost just under 0.05 and 55 just over.
    expect(0.5 - winChanceFromCp(-54)).toBeLessThan(0.05)
    expect(0.5 - winChanceFromCp(-55)).toBeGreaterThan(0.05)
    expect((await judge(-54)).correct).toBe(true)
    expect((await judge(-55)).correct).toBe(false)
  })

  it('accepts nothing but mate when there is a mate in one, even when a slower mate remains', async () => {
    const mating: FindBetterMoveDrill = { ...withMate, bestUci: 'h5f7' }
    expect(validateDrill(mating)).toBeNull()
    const wrong = {
      correct: false,
      message: 'That misses a mate in one. The best move was Qxf7#.',
      showUci: 'h5f7',
    }
    // The board decides, so the engine is not asked and what it would say does not matter.
    const engine = scripted(mating.fen, { c4f7: { mate: 4 } })
    expect(await judgeFindBetterMove(mating, 'c4f7', engine)).toEqual(wrong)
    expect(engine.calls).toEqual([])
    expect(await judgeFindBetterMove(mating, 'c4f7')).toEqual(wrong)
    // Also when the stored best move is not the mate.
    expect(await judgeFindBetterMove(withMate, 'c4f7', engine)).toEqual(wrong)
    expect(await judgeFindBetterMove(withMate, 'g1f3')).toMatchObject({
      message: 'That is the move you played in the game. The best move was Qxf7#.',
      showUci: 'h5f7',
    })
  })

  it('makes the engine forget earlier drills before it searches, and only then', async () => {
    const engine = scripted(white.fen, { d2e3: { cp: 20 }, e1c1: { cp: 20 } })
    await judgeFindBetterMove(white, 'e1c1', engine)
    expect(engine.newGames).toEqual([])
    await judgeFindBetterMove(white, 'd2e3', engine)
    await judgeFindBetterMove(white, 'd2e3', engine)
    expect(engine.newGames).toEqual([0, 2])
  })

  it('rejects with an AbortError when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const engine = fakeEngine()
    for (const attempt of ['d2e3', 'e1c1']) {
      await expect(
        judgeFindBetterMove(white, attempt, engine, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' })
    }
    expect(engine.calls).toEqual([])
  })

  it('rejects with an AbortError when the signal aborts during a search', async () => {
    const controller = new AbortController()
    const engine = hangingEngine()
    const pending = judgeFindBetterMove(white, 'd2e3', engine, { signal: controller.signal })
    await Promise.resolve()
    expect(engine.calls).toHaveLength(1)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects with an AbortError when the signal aborts after the last search', async () => {
    const controller = new AbortController()
    const engine = {
      evaluate: async () => {
        controller.abort()
        return { cp: 20 }
      },
      dispose: () => {},
    }
    await expect(
      judgeFindBetterMove(white, 'd2e3', engine, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it("passes on the engine's error", async () => {
    const engine = fakeEngine(() => {
      throw new Error('engine crashed')
    })
    await expect(judgeFindBetterMove(white, 'd2e3', engine)).rejects.toThrow('engine crashed')
  })
})

describe('judgeSpotThreat', () => {
  const mate: SpotThreatDrill = pick(drillsOf(scholars()), 'spot-threat', 5)
  const capture: SpotThreatDrill = pick(drillsOf(scandinavian()), 'spot-threat', 24)

  it('accepts any of the threats and names it', () => {
    expect(mate.threats).toEqual(['h5f7'])
    expect(judgeSpotThreat(mate, 'h5f7')).toEqual({ correct: true, message: 'Correct. Qxf7# was the threat.' })
    const two: SpotThreatDrill = { ...capture, threats: ['b5c4', 'f4f3'] }
    expect(judgeSpotThreat(two, 'f4f3')).toEqual({ correct: true, message: 'Correct. Qxf3 was the threat.' })
    expect(judgeSpotThreat(capture, 'b5c4')).toEqual({ correct: true, message: 'Correct. bxc4 was the threat.' })
  })

  it('rejects any other move and shows the first threat', () => {
    // Bxf7+ wins a pawn, but the threat is the mate.
    for (const attempt of ['c4f7', 'h5e5', 'g1f3', 'f7h5', '']) {
      expect(judgeSpotThreat(mate, attempt)).toEqual({
        correct: false,
        message: 'Not quite. The threat was Qxf7#.',
        showUci: 'h5f7',
      })
    }
    expect(judgeSpotThreat(capture, 'f4f3')).toEqual({
      correct: false,
      message: 'Not quite. The threat was bxc4.',
      showUci: 'b5c4',
    })
  })
})

describe('judgeSafeOrBlunder', () => {
  const mated: SafeOrBlunderDrill = pick(drillsOf(scholars()), 'safe-or-blunder', 5)
  const hung: SafeOrBlunderDrill = pick(drillsOf(scandinavian()), 'safe-or-blunder', 20)
  const safeWhite: SafeOrBlunderDrill = pick(drillsOf(scandinavian()), 'safe-or-blunder', 14)
  const safeBlack: SafeOrBlunderDrill = pick(drillsOf(scotch()), 'safe-or-blunder', 5)

  it('uses one blunder and one safe move of each colour', () => {
    expect([mated, hung, safeWhite, safeBlack].map((drill) => [drill.orientation, drill.isBlunder])).toEqual([
      ['black', true],
      ['white', true],
      ['white', false],
      ['black', false],
    ])
  })

  it('names the refutation of a blunder, whatever the answer', () => {
    expect(judgeSafeOrBlunder(mated, 'blunder')).toEqual({
      correct: true,
      message: 'Correct. It loses to Qxf7#.',
      showUci: 'h5f7',
    })
    expect(judgeSafeOrBlunder(mated, 'safe')).toEqual({
      correct: false,
      message: 'Not safe. It loses to Qxf7#.',
      showUci: 'h5f7',
    })
    expect(judgeSafeOrBlunder(hung, 'blunder')).toEqual({
      correct: true,
      message: 'Correct. It loses to Qxf4.',
      showUci: 'c7f4',
    })
    expect(judgeSafeOrBlunder(hung, 'safe')).toEqual({
      correct: false,
      message: 'Not safe. It loses to Qxf4.',
      showUci: 'c7f4',
    })
  })

  it('says that a safe move was safe', () => {
    expect(judgeSafeOrBlunder(safeWhite, 'safe')).toEqual({ correct: true, message: 'Correct. h3 was safe.' })
    expect(judgeSafeOrBlunder(safeWhite, 'blunder')).toEqual({ correct: false, message: 'Not quite. h3 was safe.' })
    expect(judgeSafeOrBlunder(safeBlack, 'safe')).toEqual({ correct: true, message: 'Correct. exd4 was safe.' })
    expect(judgeSafeOrBlunder(safeBlack, 'blunder')).toEqual({ correct: false, message: 'Not quite. exd4 was safe.' })
  })
})
