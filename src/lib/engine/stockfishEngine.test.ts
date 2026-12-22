// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStockfishEngine, StockfishEngine, type EnginePort } from './stockfishEngine'

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const BLACK_UP_A_QUEEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR b KQkq - 0 1'
const WHITE_MATES = '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1'
const BLACK_MATES = 'r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1'
const WHITE_IS_MATED = '6k1/8/8/8/8/8/5PPP/r5K1 w - - 0 1'
const STALEMATE = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'

/**
 * A scripted stand-in for the Stockfish worker. It answers the handshake by
 * itself, records every command and lets a test send engine output by hand.
 */
class FakeWorker implements EnginePort {
  readonly commands: string[] = []
  terminated = false
  /** Set to false to test a worker that never answers the handshake. */
  answersHandshake = true
  private readonly messageListeners: ((event: { data: unknown }) => void)[] = []
  private readonly errorListeners: ((event: { message?: string }) => void)[] = []

  postMessage(command: string): void {
    if (this.terminated) throw new Error('postMessage after terminate')
    this.commands.push(command)
    if (!this.answersHandshake) return
    if (command === 'uci') this.emit('id name Stockfish 19 Lite', 'option name Hash type spin', 'uciok')
    if (command === 'isready') this.emit('readyok')
  }

  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void
  addEventListener(
    type: 'message' | 'error',
    listener: (event: { data: unknown; message?: string }) => void,
  ): void {
    if (type === 'message') this.messageListeners.push(listener)
    else this.errorListeners.push(listener as (event: { message?: string }) => void)
  }

  terminate(): void {
    this.terminated = true
  }

  /** Sends lines from the engine to the page, one message per line. */
  emit(...lines: string[]): void {
    for (const data of lines) {
      for (const listener of this.messageListeners) listener({ data })
    }
  }

  emitError(message: string): void {
    for (const listener of this.errorListeners) listener({ message })
  }

  /** The commands sent after the handshake. */
  get searchCommands(): string[] {
    return this.commands.filter((command) => command !== 'uci' && command !== 'isready')
  }
}

async function startEngine() {
  const worker = new FakeWorker()
  const engine = await createStockfishEngine({ port: worker })
  return { worker, engine }
}

/** Lets pending promise callbacks run. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('handshake', () => {
  it('sends uci, then isready, and resolves on readyok', async () => {
    const { worker } = await startEngine()
    expect(worker.commands).toEqual(['uci', 'isready'])
  })

  it('waits for uciok before sending isready', async () => {
    const worker = new FakeWorker()
    worker.answersHandshake = false
    let started = false
    const pending = createStockfishEngine({ port: worker }).then(() => {
      started = true
    })

    expect(worker.commands).toEqual(['uci'])
    worker.emit('id name Stockfish 19 Lite')
    expect(worker.commands).toEqual(['uci'])
    worker.emit('uciok')
    expect(worker.commands).toEqual(['uci', 'isready'])
    await settle()
    expect(started).toBe(false)

    worker.emit('readyok')
    await pending
    expect(started).toBe(true)
  })

  it('rejects when the worker reports an error', async () => {
    const worker = new FakeWorker()
    worker.answersHandshake = false
    const pending = createStockfishEngine({ port: worker })
    worker.emitError('script failed to load')
    await expect(pending).rejects.toThrow('script failed to load')
    expect(worker.terminated).toBe(true)
  })

  it('rejects when the engine does not answer in time', async () => {
    vi.useFakeTimers()
    const worker = new FakeWorker()
    worker.answersHandshake = false
    const pending = createStockfishEngine({ port: worker, startTimeoutMs: 5000 })
    const outcome = expect(pending).rejects.toThrow('did not start in time')
    await vi.advanceTimersByTimeAsync(5000)
    await outcome
    expect(worker.terminated).toBe(true)
  })

  it('rejects evaluate before the handshake is done', async () => {
    const worker = new FakeWorker()
    worker.answersHandshake = false
    const engine = new StockfishEngine(worker)
    await expect(engine.evaluate(START, { depth: 8 })).rejects.toThrow('not ready')
  })
})

describe('evaluate', () => {
  it('searches the position and resolves with the evaluation', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(START, { depth: 10 })
    expect(worker.searchCommands).toEqual([`position fen ${START}`, 'go depth 10'])

    worker.emit(
      'info string Network replica 1: Local memory.',
      'info depth 9 seldepth 13 multipv 1 score cp 26 nodes 5862 pv e2e4 e7e6',
      'info depth 10 seldepth 16 multipv 1 score cp 30 nodes 10556 pv e2e4 c7c5 g1f3',
      'bestmove e2e4 ponder c7c5',
    )
    await expect(pending).resolves.toEqual({
      cp: 30,
      best: 'e2e4',
      pv: ['e2e4', 'c7c5', 'g1f3'],
      depth: 10,
    })
  })

  it('accepts several lines in one message', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(START, { depth: 4 })
    worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4 d7d5\nbestmove d2d4 ponder d7d5\n')
    await expect(pending).resolves.toMatchObject({ cp: 22, best: 'd2d4', depth: 4 })
  })

  it('ignores messages that are not text', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(START, { depth: 4 })
    for (const data of [undefined, 42, { type: 'progress' }]) {
      worker.emit(data as unknown as string)
    }
    worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4', 'bestmove d2d4')
    await expect(pending).resolves.toMatchObject({ cp: 22 })
  })

  it('flips the score to the point of view of White when Black is to move', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 8 })
    worker.emit('info depth 8 multipv 1 score cp 874 pv d7d5 e2e3', 'bestmove d7d5 ponder e2e3')
    await expect(pending).resolves.toEqual({
      cp: -874,
      best: 'd7d5',
      pv: ['d7d5', 'e2e3'],
      depth: 8,
    })
  })

  it('reports a mate for White as a positive number', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(WHITE_MATES, { depth: 8 })
    worker.emit('info depth 8 seldepth 2 multipv 1 score mate 1 nodes 219 pv a1a8', 'bestmove a1a8')
    await expect(pending).resolves.toEqual({ mate: 1, best: 'a1a8', pv: ['a1a8'], depth: 8 })
  })

  it('reports a mate for Black as a negative number', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(BLACK_MATES, { depth: 8 })
    worker.emit('info depth 8 seldepth 2 multipv 1 score mate 1 nodes 219 pv a8a1', 'bestmove a8a1')
    await expect(pending).resolves.toEqual({ mate: -1, best: 'a8a1', pv: ['a8a1'], depth: 8 })
  })

  it('reports being mated from the point of view of White', async () => {
    const { worker, engine } = await startEngine()
    const white = engine.evaluate(START, { depth: 8 })
    worker.emit('info depth 8 multipv 1 score mate -2 pv g1h1 a8a1', 'bestmove g1h1')
    await expect(white).resolves.toMatchObject({ mate: -2 })

    const black = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 8 })
    worker.emit('info depth 8 multipv 1 score mate -2 pv g8h8 a1a8', 'bestmove g8h8')
    await expect(black).resolves.toMatchObject({ mate: 2 })
  })

  it('handles checkmate and stalemate positions', async () => {
    const { worker, engine } = await startEngine()
    const mated = engine.evaluate(WHITE_IS_MATED, { depth: 8 })
    worker.emit('info depth 0 score mate 0', 'bestmove (none)')
    await expect(mated).resolves.toEqual({ mate: 0, depth: 0 })

    const stalemate = engine.evaluate(STALEMATE, { depth: 8 })
    worker.emit('info depth 0 score cp 0', 'bestmove (none)')
    await expect(stalemate).resolves.toEqual({ cp: 0, depth: 0 })
  })

  it('rejects bad input without sending anything to the engine', async () => {
    const { worker, engine } = await startEngine()
    await expect(engine.evaluate('not a fen', { depth: 8 })).rejects.toThrow('Invalid FEN')
    await expect(engine.evaluate(START, { depth: 0 })).rejects.toThrow('Invalid search depth')
    expect(worker.searchCommands).toEqual([])
  })

  it('ignores engine output when no search is running', async () => {
    const { worker, engine } = await startEngine()
    worker.emit('info depth 3 multipv 1 score cp 500 pv a2a3', 'bestmove a2a3')
    const pending = engine.evaluate(START, { depth: 4 })
    worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4', 'bestmove d2d4')
    await expect(pending).resolves.toMatchObject({ cp: 22, best: 'd2d4' })
  })
})

describe('queue', () => {
  it('runs one search at a time, in the order the calls were made', async () => {
    const { worker, engine } = await startEngine()
    const first = engine.evaluate(START, { depth: 6 })
    const second = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 7 })
    const third = engine.evaluate(WHITE_MATES, { depth: 8 })

    expect(worker.searchCommands).toEqual([`position fen ${START}`, 'go depth 6'])

    worker.emit('info depth 6 multipv 1 score cp 25 pv e2e4', 'bestmove e2e4')
    await expect(first).resolves.toMatchObject({ cp: 25, best: 'e2e4' })
    expect(worker.searchCommands.slice(2)).toEqual([
      `position fen ${BLACK_UP_A_QUEEN}`,
      'go depth 7',
    ])

    worker.emit('info depth 7 multipv 1 score cp 900 pv d7d5', 'bestmove d7d5')
    await expect(second).resolves.toMatchObject({ cp: -900, best: 'd7d5' })
    expect(worker.searchCommands.slice(4)).toEqual([`position fen ${WHITE_MATES}`, 'go depth 8'])

    worker.emit('info depth 8 multipv 1 score mate 1 pv a1a8', 'bestmove a1a8')
    await expect(third).resolves.toMatchObject({ mate: 1, best: 'a1a8' })
    expect(worker.searchCommands).toHaveLength(6)
  })
})

describe('abort', () => {
  it('rejects at once when the signal is already aborted', async () => {
    const { worker, engine } = await startEngine()
    const pending = engine.evaluate(START, { depth: 8, signal: AbortSignal.abort() })
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' })
    expect(worker.searchCommands).toEqual([])
  })

  it('stops a running search and rejects with an AbortError', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const pending = engine.evaluate(START, { depth: 30, signal: controller.signal })
    worker.emit('info depth 5 multipv 1 score cp 20 pv e2e4')

    controller.abort()
    const error = await pending.catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(DOMException)
    expect(error).toMatchObject({ name: 'AbortError', message: 'Aborted' })
    expect(worker.searchCommands.at(-1)).toBe('stop')
  })

  it('stays usable: the next call waits for the stopped search to end', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const aborted = engine.evaluate(START, { depth: 30, signal: controller.signal })
    worker.emit('info depth 5 multipv 1 score cp 20 pv e2e4')
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })

    const next = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 8 })
    // The engine has not confirmed the stop yet, so nothing new is sent.
    expect(worker.searchCommands.at(-1)).toBe('stop')

    // Late output of the stopped search must not end up in the next result.
    worker.emit('info depth 6 multipv 1 score cp 21 pv e2e4 e7e5', 'bestmove e2e4 ponder e7e5')
    expect(worker.searchCommands.slice(-2)).toEqual([
      `position fen ${BLACK_UP_A_QUEEN}`,
      'go depth 8',
    ])

    worker.emit('info depth 8 multipv 1 score cp 880 pv d7d5', 'bestmove d7d5')
    await expect(next).resolves.toEqual({ cp: -880, best: 'd7d5', pv: ['d7d5'], depth: 8 })
  })

  it('removes a queued call without disturbing the running search', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const first = engine.evaluate(START, { depth: 6 })
    const second = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 6, signal: controller.signal })
    const third = engine.evaluate(WHITE_MATES, { depth: 6 })

    controller.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.searchCommands).not.toContain('stop')

    worker.emit('info depth 6 multipv 1 score cp 25 pv e2e4', 'bestmove e2e4')
    await expect(first).resolves.toMatchObject({ cp: 25 })
    expect(worker.searchCommands.slice(2)).toEqual([`position fen ${WHITE_MATES}`, 'go depth 6'])

    worker.emit('info depth 6 multipv 1 score mate 1 pv a1a8', 'bestmove a1a8')
    await expect(third).resolves.toMatchObject({ mate: 1 })
  })

  it('does nothing when the signal aborts after the search finished', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const pending = engine.evaluate(START, { depth: 6, signal: controller.signal })
    worker.emit('info depth 6 multipv 1 score cp 25 pv e2e4', 'bestmove e2e4')
    await expect(pending).resolves.toMatchObject({ cp: 25 })

    controller.abort()
    expect(worker.searchCommands).not.toContain('stop')
  })
})

describe('dispose', () => {
  it('terminates the worker and rejects running and queued calls', async () => {
    const { worker, engine } = await startEngine()
    const running = engine.evaluate(START, { depth: 20 })
    const queued = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 20 })

    engine.dispose()
    expect(worker.terminated).toBe(true)
    await expect(running).rejects.toThrow('disposed')
    await expect(queued).rejects.toThrow('disposed')
  })

  it('rejects calls made after dispose', async () => {
    const { worker, engine } = await startEngine()
    engine.dispose()
    await expect(engine.evaluate(START, { depth: 8 })).rejects.toThrow('disposed')
    expect(worker.searchCommands).toEqual([])
  })

  it('can be called twice and ignores late engine output', async () => {
    const { worker, engine } = await startEngine()
    const running = engine.evaluate(START, { depth: 20 })
    engine.dispose()
    engine.dispose()
    worker.emit('bestmove e2e4')
    await expect(running).rejects.toThrow('disposed')
  })

  it('does not send stop when a signal aborts after dispose', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const running = engine.evaluate(START, { depth: 20, signal: controller.signal })
    engine.dispose()
    await expect(running).rejects.toThrow('disposed')
    controller.abort()
    expect(worker.searchCommands).not.toContain('stop')
  })
})

describe('worker failure', () => {
  it('rejects running and queued calls and later ones', async () => {
    const { worker, engine } = await startEngine()
    const running = engine.evaluate(START, { depth: 20 })
    const queued = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 20 })

    worker.emitError('out of memory')
    await expect(running).rejects.toThrow('out of memory')
    await expect(queued).rejects.toThrow('out of memory')
    await expect(engine.evaluate(START, { depth: 8 })).rejects.toThrow('out of memory')
    expect(worker.terminated).toBe(true)
  })
})
