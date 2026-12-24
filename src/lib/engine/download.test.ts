import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadFile, downloadWasm, EngineDownloadError } from './download'
import { createStockfishEngine } from './stockfishEngine'

const WASM = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)

/** A response whose body arrives in pieces, one each time `next` is called. */
function pieces(signal?: AbortSignal | null) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) })
  signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
  return {
    response: new Response(body, { headers: { 'content-type': 'application/wasm' } }),
    next: (bytes: Uint8Array) => controller.enqueue(bytes),
    end: () => controller.close(),
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('downloadFile', () => {
  it('reports a missing connection at once', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')))
    await expect(downloadFile('/engine.wasm')).rejects.toThrow(EngineDownloadError)
  })

  it('reports a file the server does not have', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }))
    await expect(downloadFile('/engine.wasm')).rejects.toThrow('the server answered 404')
  })

  it('does not take the sign-in page of a public network for the file', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))
    await expect(downloadFile('/engine.js')).rejects.toThrow(EngineDownloadError)
  })

  it('lets a slow connection take its time, as long as something arrives', async () => {
    vi.useFakeTimers()
    const slow = pieces()
    vi.stubGlobal('fetch', async () => slow.response)
    let size: number | undefined
    const done = downloadFile('/engine.wasm').then((file) => (size = file.size))
    // Ten minutes, with one byte every 25 seconds.
    for (let i = 0; i < 24; i++) {
      await vi.advanceTimersByTimeAsync(25_000)
      slow.next(Uint8Array.of(i))
    }
    await vi.advanceTimersByTimeAsync(25_000)
    expect(size).toBeUndefined()
    slow.end()
    await done
    expect(size).toBe(24)
  })

  it('gives up when nothing arrives any more', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const stuck = pieces(init.signal)
      stuck.next(Uint8Array.of(1))
      return stuck.response
    })
    const failed = vi.fn()
    downloadFile('/engine.wasm').catch(failed)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(failed).toHaveBeenCalledWith(expect.any(EngineDownloadError))
  })

  it('stops with an AbortError when it is told to', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => pieces(init.signal).response)
    const controller = new AbortController()
    const download = downloadFile('/engine.wasm', { signal: controller.signal })
    controller.abort()
    await expect(download).rejects.toMatchObject({ name: 'AbortError' })
  })
})

it('checks that a WebAssembly file is one', async () => {
  vi.stubGlobal('fetch', async () => new Response(WASM))
  expect((await downloadWasm('/engine.wasm')).type).toBe('application/wasm')
  vi.stubGlobal('fetch', async () => new Response('something else'))
  await expect(downloadWasm('/engine.wasm')).rejects.toThrow('the file is damaged')
})

describe('starting the engine', () => {
  const workers: string[] = []
  /** Answers the handshake, or fails like a worker whose script cannot be loaded. */
  function stubWorker(loads: boolean) {
    vi.stubGlobal(
      'Worker',
      class {
        private readonly listeners: Record<string, (event: unknown) => void> = {}
        constructor(url: URL) {
          workers.push(url.href)
          if (!loads) setTimeout(() => this.listeners.error(new Event('error')))
        }
        addEventListener(type: string, listener: (event: unknown) => void) {
          this.listeners[type] = listener
        }
        postMessage(command: string) {
          if (loads) queueMicrotask(() => this.listeners.message({ data: command === 'uci' ? 'uciok' : 'readyok' }))
        }
        terminate() {}
      },
    )
  }

  beforeEach(() => {
    workers.length = 0
    URL.createObjectURL = vi.fn(() => 'blob:here/1')
    URL.revokeObjectURL = vi.fn()
  })

  // First, because a file that is here is kept for the engines after it.
  it('fails at once, without a worker, when the WebAssembly file cannot be downloaded', async () => {
    stubWorker(true)
    vi.stubGlobal('fetch', async (url: string) => (url.includes('.wasm') ? new Response('', { status: 404 }) : new Response('js')))
    await expect(createStockfishEngine()).rejects.toThrow(EngineDownloadError)
    expect(workers).toEqual([])
  })

  it('says that the download failed when the worker script cannot be loaded', async () => {
    stubWorker(false)
    vi.stubGlobal('fetch', async (url: string) => new Response(url.includes('.wasm') ? WASM : 'js'))
    await expect(createStockfishEngine()).rejects.toThrow(EngineDownloadError)
  })

  it('gives the worker the downloaded file, and downloads it only once', async () => {
    stubWorker(true)
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return new Response(url.includes('.wasm') ? WASM : 'js')
    })
    await createStockfishEngine()
    await createStockfishEngine()
    expect(workers[0]).toMatch(/\.js#blob%3Ahere%2F1$/)
    expect(urls.filter((url) => url.includes('.wasm'))).toHaveLength(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })
})
