import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CHECK_EVERY_MS, KEEP_ENGINE_AFTER_MS, runAppWorker, type AppWorker } from './appWorker'

/** A worker that knows its version, or one that never answers. */
class FakeWorker extends EventTarget {
  state = 'installed'
  readonly messages: { type: string }[] = []
  readonly version: string | null
  constructor(version: string | null) {
    super()
    this.version = version
  }
  postMessage(message: { type: string }, transfer?: MessagePort[]) {
    this.messages.push(message)
    if (message.type === 'version' && this.version) transfer?.[0].postMessage(this.version)
  }
  types = () => this.messages.map((message) => message.type).filter((type) => type !== 'version')
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null
  waiting: FakeWorker | null = null
  active: FakeWorker | null = null
  update = vi.fn(async () => {})
}

let registration: FakeRegistration
let container: EventTarget & { controller: FakeWorker | null; register: ReturnType<typeof vi.fn> }
const onUpdate = vi.fn()
const reload = vi.fn()
let running: AppWorker

beforeEach(() => {
  registration = new FakeRegistration()
  container = Object.assign(new EventTarget(), { controller: null, register: vi.fn(async () => registration) })
  onUpdate.mockReset()
  reload.mockReset()
})

afterEach(() => {
  running.stop()
  vi.useRealTimers()
})

async function start(version = 'one', keepEngine = true) {
  running = runAppWorker({
    container: container as unknown as ServiceWorkerContainer,
    version,
    onUpdate,
    reload,
    keepEngine,
  })
  await vi.waitFor(() => expect(container.register).toHaveBeenCalled())
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

it('registers the worker past the cache of the browser', async () => {
  await start()
  expect(container.register).toHaveBeenCalledWith(new URL('sw.js', document.baseURI), { updateViaCache: 'none' })
})

it('offers a new version when one is waiting, and reloads only after the user asked and it took over', async () => {
  const waiting = (registration.waiting = new FakeWorker('two'))
  container.controller = new FakeWorker('one')
  await start()
  await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1))
  expect(waiting.types()).toEqual([])
  expect(reload).not.toHaveBeenCalled()

  running.update()
  expect(waiting.types()).toEqual(['activate'])
  expect(reload).not.toHaveBeenCalled()
  container.controller = waiting
  container.dispatchEvent(new Event('controllerchange'))
  expect(reload).toHaveBeenCalledTimes(1)
})

it('reloads after 3 seconds when the new worker does not take over', async () => {
  registration.waiting = new FakeWorker('two')
  await start()
  await vi.waitFor(() => expect(onUpdate).toHaveBeenCalled())
  vi.useFakeTimers()
  running.update()
  vi.advanceTimersByTime(2900)
  expect(reload).not.toHaveBeenCalled()
  vi.advanceTimersByTime(200)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('says nothing about a waiting worker while a later one is on its way, or before it has asked for one', async () => {
  // Version two waits, and this page is already of version three.
  const two = (registration.waiting = new FakeWorker('two'))
  container.controller = new FakeWorker('one')
  registration.update.mockImplementation(async () => {
    registration.installing = new FakeWorker('three')
    registration.dispatchEvent(new Event('updatefound'))
  })
  await start('three')
  await settle()
  expect(registration.update).toHaveBeenCalledTimes(1)
  expect(two.messages).toEqual([])
  expect(onUpdate).not.toHaveBeenCalled()
})

it('takes the notice back when the version of the page takes over', async () => {
  registration.waiting = new FakeWorker('two')
  container.controller = new FakeWorker('one')
  await start('three')
  await vi.waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith(true))
  registration.waiting = null
  container.controller = new FakeWorker('three')
  container.dispatchEvent(new Event('controllerchange'))
  await vi.waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith(false))
})

it('notices a new version that comes in while the page is open', async () => {
  container.controller = new FakeWorker('one')
  await start()
  await settle()
  const coming = (registration.installing = new FakeWorker('two'))
  coming.state = 'installing'
  registration.dispatchEvent(new Event('updatefound'))
  coming.state = 'installed'
  registration.installing = null
  registration.waiting = coming
  coming.dispatchEvent(new Event('statechange'))
  await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1))
})

it('lets the worker of its own version take over without a question', async () => {
  // The page came from the network and is newer than the worker that runs.
  const waiting = (registration.waiting = new FakeWorker('one'))
  container.controller = new FakeWorker('zero')
  await start()
  await vi.waitFor(() => expect(waiting.types()).toEqual(['activate']))
  container.controller = waiting
  container.dispatchEvent(new Event('controllerchange'))
  await settle()
  expect(onUpdate).not.toHaveBeenCalledWith(true)
  expect(reload).not.toHaveBeenCalled()
})

it('does not reload when another window changed to a new version, but offers it', async () => {
  container.controller = new FakeWorker('one')
  await start()
  container.controller = new FakeWorker('two')
  container.dispatchEvent(new Event('controllerchange'))
  await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1))
  expect(reload).not.toHaveBeenCalled()
  running.update()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('has the engine kept some time after the start, unless data is to be saved', async () => {
  vi.useFakeTimers()
  for (const keepEngine of [true, false]) {
    const worker = (container.controller = new FakeWorker('one'))
    await start('one', keepEngine)
    await vi.advanceTimersByTimeAsync(KEEP_ENGINE_AFTER_MS - 1000)
    expect(worker.messages.every((message) => !('keepEngine' in message && message.keepEngine))).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(worker.messages.at(-1)).toEqual({ type: 'running', version: 'one', keepEngine })
    running.stop()
  }
})

it('looks for a new version when an app that was open for long comes back', async () => {
  await start()
  await settle()
  registration.update.mockClear()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(registration.update).not.toHaveBeenCalled()
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CHECK_EVERY_MS)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(registration.update).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

it('does nothing when the worker cannot be registered', async () => {
  container.register.mockRejectedValue(new Error('not allowed'))
  await start()
  await settle()
  running.update()
  expect(reload).toHaveBeenCalledTimes(1)
  expect(onUpdate).not.toHaveBeenCalled()
})
