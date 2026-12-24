/**
 * Fetches the files of the engine before it is started. A worker whose
 * WebAssembly file cannot be loaded says nothing at all, so without this a
 * missing connection could only be told by waiting for a long time.
 */

/** How long a download may bring nothing at all before it counts as failed, in milliseconds. */
export const STALL_MS = 30_000

/** Thrown when a file of the engine could not be downloaded: a matter of the connection, not of the engine. */
export class EngineDownloadError extends Error {
  constructor(detail: string, options?: ErrorOptions) {
    super(`The chess engine could not be downloaded: ${detail}`, options)
    this.name = 'EngineDownloadError'
  }
}

/** Settings of `downloadFile`. */
export interface DownloadOptions {
  /** Gives up. The promise then rejects with an `AbortError`. */
  signal?: AbortSignal
  /** `STALL_MS` by default. */
  stallMs?: number
}

/**
 * Downloads one file. Rejects with an `EngineDownloadError` as soon as the
 * browser reports a failure, when the server does not have the file, and when
 * nothing arrives for `stallMs`. There is no limit on the whole download: as
 * long as something keeps arriving, a slow connection may take its time.
 */
export async function downloadFile(url: string, options: DownloadOptions = {}): Promise<Blob> {
  const { signal, stallMs = STALL_MS } = options
  const controller = new AbortController()
  const stop = () => controller.abort()
  if (signal?.aborted) stop()
  signal?.addEventListener('abort', stop)
  let timer: ReturnType<typeof setTimeout> | undefined
  const stillMoving = () => {
    clearTimeout(timer)
    timer = setTimeout(stop, stallMs)
  }
  try {
    stillMoving()
    const response = await fetch(url, { signal: controller.signal, credentials: 'same-origin' })
    if (!response.ok) throw new EngineDownloadError(`the server answered ${response.status}`)
    const type = response.headers.get('content-type') ?? ''
    // The sign-in page of a public network answers every address with a page of its own.
    if (type.includes('text/html')) throw new EngineDownloadError('a web page came instead of the file')
    if (!response.body) return await response.blob()
    const reader = response.body.getReader()
    const parts: Uint8Array<ArrayBuffer>[] = []
    for (;;) {
      stillMoving()
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
    }
    return new Blob(parts, { type })
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (error instanceof EngineDownloadError) throw error
    if (controller.signal.aborted) throw new EngineDownloadError('nothing arrived any more', { cause: error })
    throw new EngineDownloadError('no connection', { cause: error })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

/** Downloads a WebAssembly file and checks that it is one. See `downloadFile`. */
export async function downloadWasm(url: string, options: DownloadOptions = {}): Promise<Blob> {
  const file = await downloadFile(url, options)
  const start = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  if (String.fromCharCode(...start) !== '\0asm') throw new EngineDownloadError('the file is damaged')
  // The type lets the browser compile it while reading.
  return new Blob([file], { type: 'application/wasm' })
}
