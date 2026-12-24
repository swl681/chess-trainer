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

  it('runs the handshake once when start is called again', async () => {
    vi.useFakeTimers()
    const worker = new FakeWorker()
    worker.answersHandshake = false
    const engine = new StockfishEngine(worker)
    const first = engine.start(5000)
    const second = engine.start(5000)
    expect(second).toBe(first)
    expect(worker.commands).toEqual(['uci'])

    worker.emit('uciok', 'readyok')
    await first
    expect(engine.start(5000)).toBe(first)
    expect(worker.commands).toEqual(['uci', 'isready'])

    // No stale timer may shut down the working engine later.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(worker.terminated).toBe(false)
    const pending = engine.evaluate(START, { depth: 4 })
    worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4', 'bestmove d2d4')
    await expect(pending).resolves.toMatchObject({ cp: 22 })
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

  it('runs the next search normally when the abort comes just after bestmove', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const first = engine.evaluate(START, { depth: 6, signal: controller.signal })
    const second = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 6 })

    // The result is delivered and the abort follows before the caller sees it.
    worker.emit('info depth 6 multipv 1 score cp 25 pv e2e4', 'bestmove e2e4')
    controller.abort()
    await expect(first).resolves.toMatchObject({ cp: 25, best: 'e2e4' })

    // No stop was sent, so it cannot cut the second search short.
    expect(worker.searchCommands).toEqual([
      `position fen ${START}`,
      'go depth 6',
      `position fen ${BLACK_UP_A_QUEEN}`,
      'go depth 6',
    ])
    worker.emit('info depth 6 multipv 1 score cp 900 pv d7d5', 'bestmove d7d5')
    await expect(second).resolves.toEqual({ cp: -900, best: 'd7d5', pv: ['d7d5'], depth: 6 })

    const third = engine.evaluate(WHITE_MATES, { depth: 6 })
    worker.emit('info depth 6 multipv 1 score mate 1 pv a1a8', 'bestmove a1a8')
    await expect(third).resolves.toMatchObject({ mate: 1 })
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

describe('shared abort signal', () => {
  /** Counts the abort listeners that are attached to a signal right now. */
  function countListeners(signal: AbortSignal) {
    const counts = { added: 0, removed: 0 }
    const add = signal.addEventListener.bind(signal)
    const remove = signal.removeEventListener.bind(signal)
    signal.addEventListener = (...args: Parameters<typeof add>) => {
      counts.added++
      add(...args)
    }
    signal.removeEventListener = (...args: Parameters<typeof remove>) => {
      counts.removed++
      remove(...args)
    }
    return counts
  }

  it('leaves no listener behind after many evaluations', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const counts = countListeners(controller.signal)

    for (let i = 0; i < 50; i++) {
      const pending = engine.evaluate(START, { depth: 4, signal: controller.signal })
      worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4', 'bestmove d2d4')
      await pending
    }
    expect(counts.added).toBe(50)
    expect(counts.removed).toBe(50)

    controller.abort()
    expect(worker.searchCommands).not.toContain('stop')
  })

  it('removes the listeners of aborted, queued and disposed calls', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const other = new AbortController()
    const counts = countListeners(other.signal)

    const running = engine.evaluate(START, { depth: 20, signal: controller.signal })
    const queued = engine.evaluate(START, { depth: 20, signal: controller.signal })
    const disposedRunning = engine.evaluate(START, { depth: 20, signal: other.signal })
    const disposedQueued = engine.evaluate(START, { depth: 20, signal: other.signal })
    const abortCounts = countListeners(controller.signal)

    controller.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    expect(abortCounts.removed).toBe(2)

    worker.emit('bestmove e2e4')
    engine.dispose()
    await expect(disposedRunning).rejects.toThrow('disposed')
    await expect(disposedQueued).rejects.toThrow('disposed')
    expect(counts).toEqual({ added: 2, removed: 2 })
  })
})

describe('illegal positions', () => {
  const KING_CAN_BE_CAPTURED = '7k/8/8/8/8/5q2/7r/5K2 b - - 0 1'

  it('rejects the call, sends nothing and stays usable', async () => {
    const { worker, engine } = await startEngine()
    await expect(engine.evaluate(KING_CAN_BE_CAPTURED, { depth: 8 })).rejects.toThrow(
      'side not to move is in check',
    )
    await expect(engine.evaluate('7k/8/8/8/8/8/8/8 w - - 0 1', { depth: 8 })).rejects.toThrow(
      'Invalid FEN',
    )
    expect(worker.searchCommands).toEqual([])
    expect(worker.terminated).toBe(false)

    const pending = engine.evaluate(START, { depth: 4 })
    worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4', 'bestmove d2d4')
    await expect(pending).resolves.toMatchObject({ cp: 22, best: 'd2d4' })
  })

  it('does not disturb a running search or the queue', async () => {
    const { worker, engine } = await startEngine()
    const first = engine.evaluate(START, { depth: 4 })
    const bad = engine.evaluate(KING_CAN_BE_CAPTURED, { depth: 4 })
    const last = engine.evaluate(WHITE_MATES, { depth: 4 })
    await expect(bad).rejects.toThrow('Illegal position')

    worker.emit('info depth 4 multipv 1 score cp 22 pv d2d4', 'bestmove d2d4')
    await expect(first).resolves.toMatchObject({ cp: 22 })
    worker.emit('info depth 4 multipv 1 score mate 1 pv a1a8', 'bestmove a1a8')
    await expect(last).resolves.toMatchObject({ mate: 1 })
    expect(worker.searchCommands).toEqual([
      `position fen ${START}`,
      'go depth 4',
      `position fen ${WHITE_MATES}`,
      'go depth 4',
    ])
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

describe('newGame', () => {
  it('sends ucinewgame and isready, and resolves on readyok', async () => {
    const { worker, engine } = await startEngine()
    worker.answersHandshake = false
    let done = false
    const pending = engine.newGame!().then(() => (done = true))
    expect(worker.commands.slice(2)).toEqual(['ucinewgame', 'isready'])
    await settle()
    expect(done).toBe(false)
    worker.emit('readyok')
    await pending
    expect(done).toBe(true)
  })

  it('takes its turn between the searches', async () => {
    const { worker, engine } = await startEngine()
    worker.answersHandshake = false
    const first = engine.evaluate(START, { depth: 3 })
    const cleared = engine.newGame!()
    const second = engine.evaluate(BLACK_UP_A_QUEEN, { depth: 3 })
    expect(worker.commands.slice(2)).toEqual([`position fen ${START}`, 'go depth 3'])

    worker.emit('bestmove e2e4')
    await first
    expect(worker.commands.slice(4)).toEqual(['ucinewgame', 'isready'])
    worker.emit('readyok')
    await cleared
    expect(worker.commands.slice(6)).toEqual([`position fen ${BLACK_UP_A_QUEEN}`, 'go depth 3'])
    worker.emit('info depth 3 score cp 900 pv e7e5', 'bestmove e7e5')
    expect(await second).toMatchObject({ cp: -900 })
  })

  it('is dropped from the queue when aborted before its turn', async () => {
    const { worker, engine } = await startEngine()
    const controller = new AbortController()
    const search = engine.evaluate(START, { depth: 3 })
    const cleared = engine.newGame!({ signal: controller.signal })
    controller.abort()
    await expect(cleared).rejects.toMatchObject({ name: 'AbortError' })
    worker.emit('bestmove e2e4')
    await search
    expect(worker.commands).not.toContain('ucinewgame')
    await expect(engine.newGame!({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('holds back the next search until readyok when aborted while the engine clears', async () => {
    const { worker, engine } = await startEngine()
    worker.answersHandshake = false
    const controller = new AbortController()
    const cleared = engine.newGame!({ signal: controller.signal })
    const search = engine.evaluate(START, { depth: 3 })
    controller.abort()
    await expect(cleared).rejects.toMatchObject({ name: 'AbortError' })
    // There is nothing to stop, and `stop` must not hit the search that follows.
    expect(worker.commands.slice(2)).toEqual(['ucinewgame', 'isready'])
    worker.emit('readyok')
    expect(worker.commands.slice(4)).toEqual([`position fen ${START}`, 'go depth 3'])
    worker.emit('bestmove e2e4')
    expect(await search).toMatchObject({ best: 'e2e4' })
  })

  it('rejects when the engine is disposed, during and after', async () => {
    const { worker, engine } = await startEngine()
    worker.answersHandshake = false
    const cleared = engine.newGame!()
    engine.dispose()
    await expect(cleared).rejects.toThrow('disposed')
    await expect(engine.newGame!()).rejects.toThrow('disposed')
  })
})
