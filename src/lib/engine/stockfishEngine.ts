import engineScriptUrl from 'stockfish/bin/stockfish-19-lite-single.js?url'
import engineWasmUrl from 'stockfish/bin/stockfish-19-lite-single.wasm?url'
import type { Engine, EvaluateOptions, PositionEval } from '../analysis/types'
import { downloadFile, downloadWasm, EngineDownloadError } from './download'
import { assertSearchablePosition } from './fen'
import { evaluateCommands, SearchCollector, sideToMove } from './uci'

/**
 * The part of a Web Worker the engine needs. A real `Worker` fits, and tests
 * pass a scripted fake.
 */
export interface EnginePort {
  postMessage(command: string): void
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void
  terminate(): void
}

export interface StockfishEngineOptions {
  /** The worker to talk to. A new Stockfish worker is started when absent. */
  port?: EnginePort
  /** How long to wait for the engine to answer, once its files are here. Default 60 seconds. */
  startTimeoutMs?: number
  /** Gives up the start. The promise then rejects with an `AbortError`. */
  signal?: AbortSignal
}

const DEFAULT_START_TIMEOUT_MS = 60_000

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

/** The WebAssembly file, kept once it is here, so that a later engine starts without the connection. */
let wasmFile: Blob | undefined

/**
 * Starts the single-threaded Stockfish build in a Web Worker. Its files are
 * downloaded first (see `downloadFile`), so that a failed download is known
 * at once. The URLs are resolved against the page, so the app also works from
 * a subfolder. The engine script reads the location of its WebAssembly file
 * from the URL hash, and here that is the copy just downloaded: the worker
 * needs the network for its small script only, which is in the cache by then.
 */
async function startStockfishWorker(signal?: AbortSignal): Promise<{ worker: Worker; release: () => void }> {
  const base = document.baseURI
  const script = new URL(engineScriptUrl, base)
  const [wasm] = await Promise.all([
    wasmFile ?? downloadWasm(new URL(engineWasmUrl, base).href, { signal }),
    downloadFile(script.href, { signal }),
  ])
  wasmFile = wasm
  const copy = URL.createObjectURL(wasm)
  script.hash = encodeURIComponent(copy)
  return { worker: new Worker(script), release: () => URL.revokeObjectURL(copy) }
}

/** Something the engine is asked to do, and the line that ends it. */
interface Job {
  commands: string[]
  /** Reads one line of output and returns the result when the job is done. */
  read: (line: string) => { result: unknown } | null
  /** Whether `stop` ends the job early. */
  stoppable: boolean
  signal?: AbortSignal
  resolve: (result: unknown) => void
  reject: (reason: unknown) => void
  /** Set once the caller's promise has been resolved or rejected. */
  settled: boolean
  /** The abort listener, kept so it can be removed when the job settles. */
  onAbort?: () => void
}

/**
 * Talks UCI to a Stockfish worker and does one thing at a time. Use
 * `createStockfishEngine` to get one that has finished its handshake.
 *
 * A bad FEN or an aborted search rejects only that call and the engine stays
 * usable. A worker failure or `dispose` is final: every later call rejects,
 * and a new engine must be created.
 */
export class StockfishEngine implements Engine {
  private readonly port: EnginePort
  private readonly queue: Job[] = []
  /** What the engine is busy with, until the line that ends it arrives. */
  private current: Job | undefined
  /** Called with every line until the handshake is done. */
  private handshakeLine: ((line: string) => void) | undefined
  private handshakeFail: ((reason: Error) => void) | undefined
  private ready = false
  /** Whether the worker has said anything yet. */
  private heard = false
  private started: Promise<void> | undefined
  private failure: Error | undefined

  constructor(port: EnginePort) {
    this.port = port
    port.addEventListener('message', (event) => this.onMessage(event.data))
    port.addEventListener('error', (event) => {
      // A worker whose script cannot be loaded ends with an error without a message.
      const notLoaded = !this.heard && !event.message
      this.fail(
        notLoaded
          ? new EngineDownloadError('its script could not be loaded')
          : new Error(`Engine worker failed: ${event.message ?? 'unknown error'}`),
      )
    })
  }

  /**
   * Runs the `uci` and `isready` handshake. Must finish before `evaluate` is
   * called. Rejects when the worker fails or does not answer in time. The
   * handshake runs once: a repeated call returns the first call's promise
   * and its timeout is ignored.
   */
  start(timeoutMs: number = DEFAULT_START_TIMEOUT_MS): Promise<void> {
    this.started ??= this.handshake(timeoutMs)
    return this.started
  }

  private handshake(timeoutMs: number): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('Engine did not start in time'))
      }, timeoutMs)
      this.handshakeFail = (reason) => {
        clearTimeout(timer)
        this.handshakeLine = undefined
        this.handshakeFail = undefined
        reject(reason)
      }
      this.handshakeLine = (line) => {
        if (line === 'uciok') {
          this.port.postMessage('isready')
        } else if (line === 'readyok') {
          clearTimeout(timer)
          this.handshakeLine = undefined
          this.handshakeFail = undefined
          this.ready = true
          resolve()
        }
      }
      this.port.postMessage('uci')
    })
  }

  evaluate(fen: string, options: EvaluateOptions): Promise<PositionEval> {
    const { depth, signal } = options
    return this.enqueue<PositionEval>(signal, () => {
      // Reject bad input here, before it can reach the engine. Stockfish
      // crashes on an illegal position, which would end the whole engine.
      const commands = evaluateCommands(fen, depth)
      assertSearchablePosition(fen)
      const collector = new SearchCollector(sideToMove(fen))
      const read = (line: string) => {
        const result = collector.push(line)
        return result && { result }
      }
      return { commands, read, stoppable: true }
    })
  }

  /**
   * Clears the hash table and everything else Stockfish keeps from earlier
   * searches. Waits its turn behind the searches already asked for, and
   * resolves when the engine reports that it is ready again.
   */
  newGame(options: { signal?: AbortSignal } = {}): Promise<void> {
    return this.enqueue<void>(options.signal, () => ({
      commands: ['ucinewgame', 'isready'],
      read: (line) => (line === 'readyok' ? { result: undefined } : null),
      stoppable: false,
    }))
  }

  /** Puts a job in the queue. `prepare` may throw, which rejects only this call. */
  private enqueue<T>(
    signal: AbortSignal | undefined,
    prepare: () => Pick<Job, 'commands' | 'read' | 'stoppable'>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.failure) return reject(this.failure)
      if (!this.ready) return reject(new Error('Engine is not ready'))
      if (signal?.aborted) return reject(abortError())
      let work: ReturnType<typeof prepare>
      try {
        work = prepare()
      } catch (error) {
        return reject(error)
      }

      const job: Job = { ...work, signal, resolve: resolve as Job['resolve'], reject, settled: false }
      if (signal) {
        job.onAbort = () => this.abort(job)
        signal.addEventListener('abort', job.onAbort)
      }
      this.queue.push(job)
      this.next()
    })
  }

  dispose(): void {
    this.fail(new Error('Engine was disposed'))
  }

  /** Starts the next queued job when the engine is idle. */
  private next(): void {
    if (this.current || this.failure) return
    const job = this.queue.shift()
    if (!job) return
    this.current = job
    for (const command of job.commands) this.port.postMessage(command)
  }

  /**
   * Resolves or rejects the caller's promise, once, and drops the abort
   * listener so a long-lived signal does not keep finished jobs alive.
   */
  private settle(job: Job, outcome: { result: unknown } | { error: unknown }): void {
    if (job.settled) return
    job.settled = true
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort)
    job.onAbort = undefined
    if ('result' in outcome) job.resolve(outcome.result)
    else job.reject(outcome.error)
  }

  private abort(job: Job): void {
    if (job.settled) return
    this.settle(job, { error: abortError() })
    if (this.current === job) {
      // The engine answers `stop` with a `bestmove` line. The search stays
      // current until then, so that line is not taken for the next search.
      // A new game cannot be stopped, and stays current until `readyok`.
      if (job.stoppable) this.port.postMessage('stop')
    } else {
      const index = this.queue.indexOf(job)
      if (index !== -1) this.queue.splice(index, 1)
    }
  }

  private onMessage(data: unknown): void {
    this.heard = true
    if (typeof data !== 'string' || this.failure) return
    for (const raw of data.split('\n')) {
      const line = raw.trim()
      if (line) this.onLine(line)
    }
  }

  private onLine(line: string): void {
    if (this.handshakeLine) {
      this.handshakeLine(line)
      return
    }
    const current = this.current
    if (!current) return
    const outcome = current.read(line)
    if (!outcome) return
    this.current = undefined
    this.settle(current, outcome)
    this.next()
  }

  /** Stops the worker and rejects everything that is still waiting. */
  private fail(reason: Error): void {
    if (this.failure) return
    this.failure = reason
    this.ready = false
    this.handshakeFail?.(reason)
    const jobs = this.current ? [this.current, ...this.queue] : [...this.queue]
    this.current = undefined
    this.queue.length = 0
    for (const job of jobs) this.settle(job, { error: reason })
    this.port.terminate()
  }
}

/**
 * Starts Stockfish in a Web Worker and resolves once it is ready to evaluate
 * positions. Rejects with an `EngineDownloadError` when its files cannot be
 * downloaded. Calls to `evaluate` and `newGame` run one at a time, in the order
 * made.
 *
 * An invalid or illegal FEN rejects that call only. If the worker itself
 * fails, every pending and later call rejects and the engine cannot recover:
 * dispose it and create a new one.
 */
export async function createStockfishEngine(options: StockfishEngineOptions = {}): Promise<Engine> {
  const { signal } = options
  const started = options.port ? null : await startStockfishWorker(signal)
  const engine = new StockfishEngine(options.port ?? (started?.worker as Worker))
  const stop = () => engine.dispose()
  if (signal?.aborted) stop()
  signal?.addEventListener('abort', stop)
  try {
    await engine.start(options.startTimeoutMs)
    return engine
  } catch (error) {
    if (signal?.aborted) throw abortError()
    // Whatever is wrong, the next try begins with a new copy.
    wasmFile = undefined
    throw error
  } finally {
    signal?.removeEventListener('abort', stop)
    started?.release()
  }
}
