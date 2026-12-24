// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SLICE_MS, type Work, runInSlices, runNow, shared, tryNow } from './slices'

let clock = 0
beforeEach(() => {
  clock = 0
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Work of so many steps, each of which takes 4 ms. */
function* steps(count: number, done: { steps: number }): Work<string> {
  for (let step = 0; step < count; step++) {
    clock += 4
    done.steps += 1
    yield
  }
  return 'done'
}

it('stays well under the 50 ms at which a tap feels late', () => {
  expect(SLICE_MS).toBeLessThanOrEqual(10)
})

it('does all the work at once', () => {
  expect(runNow(steps(100, { steps: 0 }))).toBe('done')
})

it('does short work at once and leaves long work to go on with', () => {
  expect(tryNow(steps(2, { steps: 0 }))).toEqual({ value: 'done' })
  const done = { steps: 0 }
  const work = steps(20, done)
  expect(tryNow(work)).toBeUndefined()
  expect(done.steps).toBe(3)
  expect(runNow(work)).toBe('done')
  expect(done.steps).toBe(20)
})

it('gives the page a turn after each stretch', async () => {
  const done = { steps: 0 }
  const running = runInSlices(steps(9, done))
  await Promise.resolve()
  for (const expected of [3, 6, 9]) {
    await vi.waitFor(() => expect(done.steps).toBe(expected), { interval: 0 })
  }
  await vi.runAllTimersAsync()
  await expect(running).resolves.toBe('done')
})

it('waits while it is held', async () => {
  const done = { steps: 0 }
  let held = true
  const running = runInSlices(steps(2, done), { held: () => held })
  await vi.advanceTimersByTimeAsync(1000)
  expect(done.steps).toBe(0)
  held = false
  await vi.runAllTimersAsync()
  await expect(running).resolves.toBe('done')
})

it('stops for good when it is aborted', async () => {
  const done = { steps: 0 }
  const abort = new AbortController()
  const settled = vi.fn()
  void runInSlices(steps(20, done), { signal: abort.signal }).then(settled, settled)
  await Promise.resolve()
  abort.abort()
  await vi.runAllTimersAsync()
  expect(done.steps).toBeLessThan(5)
  expect(settled).not.toHaveBeenCalled()
})

it('shares work: a second asker goes on where the first one was', () => {
  const done = { steps: 0 }
  const ask = shared(() => steps(10, done))
  const first = ask()
  first.next()
  first.next()
  expect(runNow(ask())).toBe('done')
  expect(done.steps).toBe(10)
  expect(first.next()).toEqual({ value: 'done', done: true })
  expect(runNow(ask())).toBe('done')
  expect(done.steps).toBe(10)
})
