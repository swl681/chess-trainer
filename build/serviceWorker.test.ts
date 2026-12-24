// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assetNames } from './engineFiles.ts'
import { serviceWorker, workerSource, writeServiceWorker, type BuildFiles } from './serviceWorker.ts'

const SCOPE = 'https://example.org/chess-trainer/'
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** What the server has at the moment, by path below the scope. */
type Site = Record<string, string>

const siteOf = (build: string): Site => ({
  './': `<html>${build}</html>`,
  [`assets/index-${build}.js`]: `code of ${build}`,
  'icons/icon.png': `icon of ${build}`,
  'assets/stockfish-1.js': 'engine',
  'assets/stockfish-2.wasm': 'engine code',
})

function filesOf(version: string, site: Site): BuildFiles {
  const files: BuildFiles = { version, shell: {}, engine: {} }
  for (const [path, text] of Object.entries(site)) {
    files[path.includes('stockfish') ? 'engine' : 'shell'][path] = sha256(text)
  }
  return files
}

/** The caches of a browser, shared by the workers of a test. */
class FakeCaches {
  readonly stores = new Map<string, Map<string, Response>>()
  async open(name: string) {
    const store = this.stores.get(name) ?? new Map<string, Response>()
    this.stores.set(name, store)
    return {
      match: async (url: string) => store.get(url)?.clone(),
      put: async (url: string, response: Response) => void store.set(url, response),
      keys: async () => Array.from(store.keys(), (url) => ({ url })),
      delete: async (request: { url: string }) => store.delete(request.url),
    }
  }
  async match(url: string, { cacheName }: { cacheName?: string } = {}) {
    for (const [name, store] of this.stores) {
      if ((cacheName === undefined || cacheName === name) && store.has(url)) return store.get(url)?.clone()
    }
  }
  has = async (name: string) => this.stores.has(name)
  keys = async () => Array.from(this.stores.keys())
  delete = async (name: string) => this.stores.delete(name)
}

let caches: FakeCaches
let site: Site
/** The addresses asked from the server, with how the browser's own cache was to be used. */
let asked: { path: string; cache?: string; byAddress: boolean }[]
let server: (path: string) => Response | Promise<Response>
let windows: { id: string; url: string; uncontrolled?: boolean }[]

beforeEach(() => {
  caches = new FakeCaches()
  site = siteOf('one')
  asked = []
  windows = []
  server = (path) => {
    const text = site[path === '' ? './' : path]
    return text === undefined ? new Response('', { status: 404 }) : new Response(text)
  }
})

afterEach(() => void vi.useRealTimers())

/** Runs the worker of a build with stand-ins for everything a browser gives it. */
function worker(files: BuildFiles, registration: { installing?: unknown; waiting?: unknown } = {}) {
  return run(workerSource(files), registration)
}

function run(source: string, registration: { installing?: unknown; waiting?: unknown } = {}) {
  const listeners: Record<string, (event: unknown) => void> = {}
  const self = {
    registration: { scope: SCOPE, unregister: vi.fn(async () => true), ...registration },
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: async (options?: { includeUncontrolled?: boolean }) =>
        windows.filter((each) => options?.includeUncontrolled || !each.uncontrolled),
    },
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] = listener),
  }
  const fetchFile = async (input: string | { url: string }, init?: { cache?: string }) => {
    const url = typeof input === 'string' ? input : input.url
    const path = url.slice(SCOPE.length)
    asked.push({ path, cache: init?.cache, byAddress: typeof input === 'string' })
    return server(path)
  }
  new Function('self', 'caches', 'fetch', source)(self, caches, fetchFile)

  /** Sends an event and waits for all the work it leads to. */
  const send = async (type: string, event: object = {}) => {
    const work: Promise<unknown>[] = []
    listeners[type]({ ...event, waitUntil: (each: Promise<unknown>) => work.push(each) })
    await Promise.all(work)
  }
  /** Asks for a file. Undefined when the worker leaves the request alone. */
  const respond = async (url: string, { mode = 'cors', method = 'GET', destination = '' } = {}) => {
    let answer: Promise<Response> | undefined
    const work: Promise<unknown>[] = []
    listeners.fetch({
      request: { url: new URL(url, SCOPE).href, mode, method, destination },
      respondWith: (each: Promise<Response>) => (answer = each),
      waitUntil: (each: Promise<unknown>) => work.push(each),
    })
    const response = await answer
    const text = await response?.text()
    await Promise.all(work)
    return { response, text }
  }
  const get = async (url: string, mode?: string, method?: string) => (await respond(url, { mode, method })).text
  return { self, send, get, respond }
}

const offline = () => {
  server = () => Promise.reject(new TypeError('Failed to fetch'))
}

const shellCaches = () => Array.from(caches.stores.keys()).filter((name) => name.includes(':shell:'))

describe('the service worker', () => {
  it('starts the app without a connection once it is installed', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    await one.send('activate')
    // Past the browser's own cache, which may hold files of the build before.
    expect(asked.every((each) => each.cache === 'no-cache')).toBe(true)
    offline()
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')
    expect(await one.get('index.html?x=1#train', 'navigate')).toBe('<html>one</html>')
    expect(await one.get('assets/index-one.js')).toBe('code of one')
  })

  it('leaves lichess.org, other origins, other folders and anything but GET alone', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    asked = []
    expect(await one.get('https://lichess.org/api/games/user/TestUser')).toBeUndefined()
    expect(await one.get('https://example.org/another-app/', 'navigate')).toBeUndefined()
    expect(await one.get('assets/index-one.js', 'cors', 'POST')).toBeUndefined()
    expect(await one.get('unknown.txt')).toBeUndefined()
    expect(asked).toEqual([])
  })

  it('shows a new build at once when there is a connection, and never mixes it with the kept one', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    site = siteOf('two')
    expect(await one.get('', 'navigate')).toBe('<html>two</html>')
    // Chromium heeds the setting only when the address is given and not the request.
    expect(asked.at(-1)).toEqual({ path: '', cache: 'no-cache', byAddress: true })
    expect(await one.get('assets/index-two.js')).toBe('code of two')
    // The kept page is still the one that goes with the kept files.
    offline()
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')
    expect(await one.get('assets/index-one.js')).toBe('code of one')
  })

  it('falls back to the kept page when the network is slow or the server is in trouble', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    server = () => new Response('', { status: 503 })
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')

    vi.useFakeTimers()
    server = () => new Promise(() => {})
    const page = one.get('', 'navigate')
    let shown: string | undefined
    void page.then((text) => (shown = text))
    await vi.advanceTimersByTimeAsync(2900)
    expect(shown).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200)
    expect(await page).toBe('<html>one</html>')
  })

  it('keeps waiting for a slow network when it has no copy', async () => {
    const one = worker(filesOf('1', site))
    vi.useFakeTimers()
    server = () => new Promise((resolve) => setTimeout(() => resolve(new Response('late')), 10_000))
    const page = one.get('', 'navigate')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await page).toBe('late')
  })

  it('does not install when a file is missing or belongs to another build, and leaves nothing behind', async () => {
    const files = filesOf('2', siteOf('two'))
    const old = worker(filesOf('1', site))
    await old.send('install')

    const { 'icons/icon.png': _missing, ...rest } = siteOf('two')
    site = rest
    await expect(worker(files).send('install')).rejects.toThrow('icons/icon.png')
    // The page of the build after it, while the worker is still the one before.
    site = { ...siteOf('two'), './': '<html>three</html>' }
    await expect(worker(files).send('install')).rejects.toThrow('./')
    expect(shellCaches()).toEqual(['chess-trainer:/chess-trainer/:shell:1'])
    offline()
    expect(await old.get('', 'navigate')).toBe('<html>one</html>')
  })

  it('takes over only when it is asked to, and says its version', async () => {
    const two = worker(filesOf('2', site))
    await two.send('install')
    expect(two.self.skipWaiting).not.toHaveBeenCalled()
    const postMessage = vi.fn()
    await two.send('message', { data: { type: 'version' }, ports: [{ postMessage }] })
    expect(postMessage).toHaveBeenCalledWith('2')
    await two.send('message', { data: { type: 'activate' } })
    expect(two.self.skipWaiting).toHaveBeenCalledTimes(1)
  })

  it('keeps the files of the build before while a window may need them, and deletes them after', async () => {
    const other = 'someone-else'
    await caches.open(other)
    await worker(filesOf('1', site)).send('install')
    site = siteOf('two')
    const two = worker(filesOf('2', site))
    await two.send('install')
    windows = [
      { id: 'a', url: SCOPE },
      { id: 'b', url: `${SCOPE}#train` },
    ]
    await two.send('activate')
    const running = { data: { type: 'running', version: '2' }, source: { id: 'a' } }
    await two.send('message', running)
    // A window of build one, now with this worker, still gets its files.
    expect(await two.get('assets/index-one.js')).toBe('code of one')

    windows = [{ id: 'a', url: SCOPE }, { id: 'c', url: 'https://example.org/another-app/' }]
    // A window of another build is no reason to tidy up.
    await two.send('message', { data: { type: 'running', version: '1' }, source: { id: 'a' } })
    expect(shellCaches()).toHaveLength(2)
    await two.send('message', running)
    expect(shellCaches()).toEqual(['chess-trainer:/chess-trainer/:shell:2'])
    expect(caches.stores.has(other)).toBe(true)
  })

  it('does not take the files of a build that is coming in for old ones', async () => {
    const files = filesOf('1', site)
    await worker(files).send('install')
    site = siteOf('two')
    await worker(filesOf('2', site)).send('install')
    site = siteOf('one')
    await worker(files, { waiting: {} }).send('message', { data: { type: 'running', version: '1' }, source: { id: 'a' } })
    expect(shellCaches()).toHaveLength(2)
  })

  it('keeps the engine when a window asks for it, or once it was used, if the file is whole', async () => {
    const files = filesOf('1', site)
    const one = worker(files)
    await one.send('install')
    expect(asked.some((each) => each.path.includes('stockfish'))).toBe(false)

    // A cut or foreign file is handed on but not kept.
    site['assets/stockfish-2.wasm'] = 'something else'
    expect(await one.get('assets/stockfish-2.wasm')).toBe('something else')
    site = siteOf('one')
    expect(await one.get('assets/stockfish-2.wasm')).toBe('engine code')
    await one.send('message', { data: { type: 'running', version: '1', keepEngine: true }, source: { id: 'a' } })
    offline()
    expect(await one.get('assets/stockfish-1.js')).toBe('engine')
    expect(await one.get('assets/stockfish-2.wasm')).toBe('engine code')
  })

  it('gives a web worker an answer without an address, so that it keeps the part after the #', async () => {
    const one = worker(filesOf('1', site))
    server = (path) => {
      const response = new Response('engine', { headers: { 'content-type': 'text/javascript' } })
      Object.defineProperty(response, 'url', { value: `${SCOPE}${path}` })
      return response
    }
    const { response, text } = await one.respond('assets/stockfish-1.js#blob', { destination: 'worker' })
    expect(response?.url).toBe('')
    expect(response?.headers.get('content-type')).toBe('text/javascript')
    expect(text).toBe('engine')
  })

  it('takes charge of the windows that are open at the first install', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    expect(one.self.clients.claim).not.toHaveBeenCalled()
    await one.send('activate')
    expect(one.self.clients.claim).toHaveBeenCalledTimes(1)
  })

  it('does not keep an answer that came from another address', async () => {
    const normal = server
    server = async (path) => {
      const response = await normal(path)
      const { clone } = response
      if (path === './' || path === '') {
        Object.defineProperty(response, 'redirected', { value: true })
        response.clone = () => clone.call(response)
      }
      return response
    }
    await expect(worker(filesOf('1', site)).send('install')).rejects.toThrow('./')
    expect(shellCaches()).toEqual([])
  })

  it('waits for windows it does not control before it deletes files', async () => {
    await worker(filesOf('1', site)).send('install')
    site = siteOf('two')
    const two = worker(filesOf('2', site))
    await two.send('install')
    windows = [{ id: 'old', url: SCOPE, uncontrolled: true }]
    await two.send('activate')
    expect(shellCaches()).toHaveLength(2)
    windows = []
    await two.send('activate')
    expect(shellCaches()).toHaveLength(1)
  })

  it('deletes the engine files of an earlier build and keeps its own', async () => {
    const one = worker(filesOf('1', site))
    await one.send('message', { data: { type: 'running', version: '1', keepEngine: true }, source: { id: 'a' } })
    const later: Site = { ...siteOf('two'), 'assets/stockfish-3.wasm': 'newer engine code' }
    delete later['assets/stockfish-2.wasm']
    site = later
    const two = worker(filesOf('2', later))
    await two.send('install')
    await two.send('message', { data: { type: 'running', version: '2', keepEngine: true }, source: { id: 'a' } })
    const engine = caches.stores.get('chess-trainer:/chess-trainer/:engine')
    expect(Array.from(engine?.keys() ?? [], (url) => url.slice(SCOPE.length)).sort()).toEqual([
      'assets/stockfish-1.js',
      'assets/stockfish-3.wasm',
    ])
  })

  it('keeps what it has when a repair or a second install of the same build fails', async () => {
    const files = filesOf('1', site)
    const one = worker(files)
    await one.send('install')
    const shell = caches.stores.get(shellCaches()[0])
    shell?.delete(`${SCOPE}icons/icon.png`)

    offline()
    await one.send('message', { data: { type: 'running', version: '1' }, source: { id: 'a' } })
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')
    // The build comes back after another one, while its cache is still there.
    await expect(worker(files).send('install')).rejects.toThrow()
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')
    expect(await one.get('assets/index-one.js')).toBe('code of one')

    // Only what is missing is fetched.
    asked = []
    server = (path) => new Response(site[path])
    await one.send('message', { data: { type: 'running', version: '1' }, source: { id: 'a' } })
    expect(asked.map((each) => each.path)).toEqual(['icons/icon.png'])
    expect(shell?.size).toBe(3)
  })

  it.each([
    ['an error', () => new Response('404', { status: 404, headers: { 'content-type': 'text/html' } })],
    ['a web page', () => new Response('<h1>sign in</h1>', { headers: { 'content-type': 'text/html' } })],
  ])('asks past the cache of the browser when that has %s in place of a file', async (_name, broken) => {
    const one = worker(filesOf('1', site))
    site = siteOf('two')
    const well = server
    server = () => (asked.at(-1)?.cache === 'reload' ? well('assets/index-two.js') : broken())
    expect(await one.get('assets/index-two.js')).toBe('code of two')
    expect(asked.map((each) => each.cache)).toEqual([undefined, 'reload'])

    // The server is still in trouble, but another worker has kept the file meanwhile.
    server = async (path) => {
      if (asked.at(-1)?.cache === 'reload') {
        await (await caches.open('chess-trainer:/chess-trainer/:shell:2')).put(`${SCOPE}${path}`, new Response('kept'))
      }
      return broken()
    }
    expect(await one.get('assets/index-two.js')).toBe('kept')
    // Without any copy it is a failure, and one that no tab holds on to.
    server = broken
    const { response } = await one.respond('assets/index-three.js')
    expect(response?.ok).toBe(false)
    expect(response?.headers.get('cache-control')).toBe('no-store')
  })

  it('fills its cache again when the browser took something from it', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    caches.stores.clear()
    await one.send('message', { data: { type: 'running', version: '1' }, source: { id: 'a' } })
    offline()
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')
  })

  it('works like no worker at all when the caches fail', async () => {
    const one = worker(filesOf('1', site))
    caches.match = () => Promise.reject(new Error('broken'))
    expect(await one.get('', 'navigate')).toBe('<html>one</html>')
    expect(await one.get('assets/index-one.js')).toBe('code of one')
  })
})

describe('the way out', () => {
  const removal = readFileSync(new URL('../src/pwa/sw-remove.js', import.meta.url), 'utf8')

  it('takes over at once, deletes only its own caches and unregisters itself', async () => {
    const one = worker(filesOf('1', site))
    await one.send('install')
    await one.send('message', { data: { type: 'running', version: '1', keepEngine: true }, source: { id: 'a' } })
    await caches.open('someone-else')
    expect(caches.stores.size).toBe(3)

    // Touching the stored games would throw: the worker gets no such thing.
    vi.stubGlobal('indexedDB', undefined)
    const last = run(removal)
    await last.send('install')
    expect(last.self.skipWaiting).toHaveBeenCalledTimes(1)
    expect(caches.stores.size).toBe(3)
    await last.send('activate')
    expect(Array.from(caches.stores.keys())).toEqual(['someone-else'])
    expect(last.self.registration.unregister).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
    // It never comes between the page and the network, and never names the stored data.
    expect(removal).not.toMatch(/'fetch'|indexedDB|localStorage/)
  })
})

describe('the build step', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'build-'))
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'index.html'), '<html><head></head></html>')
    writeFileSync(join(dir, 'assets', 'index-a.js'), 'code')
    writeFileSync(join(dir, 'assets', 'stockfish-b.wasm'), 'engine')
  })
  afterEach(() => rmSync(dir, { recursive: true }))

  it('lists every file with its hash and marks the page with the version', () => {
    const files = writeServiceWorker(dir)
    const page = readFileSync(join(dir, 'index.html'), 'utf8')
    expect(page).toContain(`<meta name="app-version" content="${files.version}" />`)
    expect(files.shell).toEqual({ './': sha256(page), 'assets/index-a.js': sha256('code') })
    expect(files.engine).toEqual({ 'assets/stockfish-b.wasm': sha256('engine') })
    expect(readFileSync(join(dir, 'sw.js'), 'utf8')).toBe(workerSource(files))
  })

  it('writes the worker, and the one that removes itself only when told to', async () => {
    const out = join(dir, 'out')
    const make = (remove: boolean) =>
      build({
        root: dir,
        configFile: false,
        logLevel: 'silent',
        plugins: [serviceWorker({ remove })],
        build: { outDir: out, emptyOutDir: true },
      })
    await make(false)
    expect(readFileSync(join(out, 'sw.js'), 'utf8')).toContain("addEventListener('fetch'")
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('name="app-version"')
    await make(true)
    const removal = readFileSync(join(out, 'sw.js'), 'utf8')
    expect(removal).toContain('registration.unregister()')
    expect(removal).not.toContain("addEventListener('fetch'")
    // A page without a version registers no worker.
    expect(readFileSync(join(out, 'index.html'), 'utf8')).not.toContain('app-version')
  })

  it('removes the worker only with SERVICE_WORKER=remove', async () => {
    const load = async (value: string | undefined) => {
      vi.resetModules()
      vi.stubEnv('SERVICE_WORKER', value)
      const made = vi.fn(() => ({ name: 'stand-in' }))
      vi.doMock('./serviceWorker.ts', () => ({ serviceWorker: made }))
      await import('../vite.config.ts')
      vi.doUnmock('./serviceWorker.ts')
      vi.unstubAllEnvs()
      return made.mock.calls
    }
    expect(await load('remove')).toEqual([[{ remove: true }]])
    expect(await load(undefined)).toEqual([[{ remove: false }]])
  })

  it('gives the two files of the engine the same name but for the ending', () => {
    const name = assetNames(process.cwd())
    const script = name({ names: ['stockfish-19-lite-single.js'] })
    expect(script).toMatch(/^assets\/\[name\]-[0-9a-f]{10}\[extname\]$/)
    expect(name({ names: ['stockfish-19-lite-single.wasm'] })).toBe(script)
    expect(name({ names: ['index.css'] })).toBe('assets/[name]-[hash][extname]')
  })

  it('gives a new version to any change and the same one to the same files', () => {
    const { version } = writeServiceWorker(dir)
    writeFileSync(join(dir, 'index.html'), '<html><head></head></html>')
    expect(writeServiceWorker(dir).version).toBe(version)
    writeFileSync(join(dir, 'index.html'), '<html><head></head></html>')
    writeFileSync(join(dir, 'manifest.webmanifest'), '{}')
    expect(writeServiceWorker(dir).version).not.toBe(version)
  })
})
