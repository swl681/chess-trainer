import { openDB } from 'idb'
import type { Engine, EvaluateOptions, PositionEval } from '../analysis/types'
import type { MoveEval, StoredGame } from '../game'

/** Scholar's Mate: Black blunders with 3... Nf6 and is mated by 4. Qxf7#. */
export const SCHOLARS_MATE = 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#'

/** The position after 3... Nf6 in Scholar's Mate, where White mates in one. */
export const BEFORE_MATE_FEN = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4'

/** The position before 3... Nf6 in Scholar's Mate. */
export const BEFORE_BLUNDER_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3'

/** A stored game with the given fields overridden. */
export function storedGame(overrides: Partial<StoredGame> = {}): StoredGame {
  return {
    id: 'game0001',
    source: 'lichess',
    white: { name: 'TestUser' },
    black: { name: 'Opponent' },
    result: '1-0',
    playedAt: 1_700_000_000_000,
    moves: SCHOLARS_MATE,
    ...overrides,
  }
}

/** Lichess evaluations for Scholar's Mate, one per move. */
export function scholarsMateEvals(): MoveEval[] {
  return [
    { cp: 20 },
    { cp: 25 },
    { cp: -10 },
    { cp: 0 },
    { cp: 10 },
    { mate: 1, best: 'g7g6' },
    { mate: 0 },
  ]
}

/** An evaluation script that knows the one blunder in Scholar's Mate. */
export function scholarsMateScript(fen: string): PositionEval {
  if (fen === BEFORE_MATE_FEN) return { mate: 1, best: 'h5f7' }
  if (fen === BEFORE_BLUNDER_FEN) return { cp: 10, best: 'g7g6' }
  return { cp: 10 }
}

export interface FakeEngine extends Engine {
  /** Every search that was started, in order. */
  calls: { fen: string; depth: number }[]
  /** For each `newGame`, how many searches had been started before it. */
  newGames: number[]
  disposed: boolean
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

/**
 * An engine stand-in that answers each search from a script. The script gets
 * the FEN and the number of the search, starting at 1, and may throw to act
 * like a failed engine. Without a script every position is equal.
 */
export function fakeEngine(
  script: (fen: string, call: number) => PositionEval | Promise<PositionEval> = () => ({ cp: 0 }),
): FakeEngine {
  const engine: FakeEngine = {
    calls: [],
    newGames: [],
    disposed: false,
    async newGame({ signal } = {}) {
      if (signal?.aborted) throw abortError()
      engine.newGames.push(engine.calls.length)
    },
    async evaluate(fen: string, { depth, signal }: EvaluateOptions) {
      if (engine.disposed) throw new Error('Engine was disposed')
      if (signal?.aborted) throw abortError()
      engine.calls.push({ fen, depth })
      const result = await script(fen, engine.calls.length)
      if (signal?.aborted) throw abortError()
      return { ...result, depth }
    },
    dispose() {
      engine.disposed = true
    },
  }
  return engine
}

/** A search that never answers and rejects only when its signal aborts. */
export function hangingEngine(): FakeEngine {
  const engine: FakeEngine = {
    calls: [],
    newGames: [],
    disposed: false,
    evaluate(fen: string, { depth, signal }: EvaluateOptions) {
      engine.calls.push({ fen, depth })
      return new Promise<PositionEval>((_resolve, reject) => {
        if (signal?.aborted) reject(abortError())
        signal?.addEventListener('abort', () => reject(abortError()))
      })
    },
    dispose() {
      engine.disposed = true
    },
  }
  return engine
}

/** Makes every stored analysis look as if it was made before the rules were recorded. */
export async function ageAnalyses(): Promise<void> {
  const db = await openDB('chess-trainer')
  for (const { rules: _rules, ...analysis } of await db.getAll('analyses')) await db.put('analyses', analysis)
  db.close()
}
