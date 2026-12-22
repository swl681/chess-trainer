import { expect, it, vi } from 'vitest'
import { REFRESH_INTERVAL_MS, createRefresher } from './refresher'

/** A refresher with a hand-made clock and reads that end when the test says so. */
function setup(intervalMs = 1000) {
  let time = 0
  let timer: { run: () => void; at: number } | undefined
  const pending: { resolve: (value: string) => void; reject: (error: unknown) => void }[] = []
  const results: string[] = []
  const errors: unknown[] = []
  const busy: boolean[] = []
  const load = vi.fn(
    () => new Promise<string>((resolve, reject) => pending.push({ resolve, reject })),
  )
  const refresher = createRefresher({
    load,
    onResult: (result) => results.push(result),
    onError: (error) => errors.push(error),
    onBusy: (state) => busy.push(state),
    intervalMs,
    now: () => time,
    setTimer: (run, ms) => (timer = { run, at: time + ms }),
    clearTimer: () => (timer = undefined),
  })
  return {
    refresher,
    load,
    results,
    errors,
    busy,
    /** Ends the oldest read that is under way. */
    async finish(value: string) {
      pending.shift()?.resolve(value)
      await Promise.resolve()
    },
    async fail(error: unknown) {
      pending.shift()?.reject(error)
      await Promise.resolve()
    },
    /** Moves the clock and runs the timer when its time has come. */
    advance(ms: number) {
      time += ms
      if (timer && timer.at <= time) {
        const { run } = timer
        timer = undefined
        run()
      }
    },
    timerSet: () => timer !== undefined,
  }
}

it('reads nothing until the screen is shown, then reads at once', async () => {
  const { refresher, load, results, busy, finish } = setup()
  refresher.invalidate()
  refresher.invalidate()
  expect(load).not.toHaveBeenCalled()

  refresher.setActive(true)
  expect(load).toHaveBeenCalledTimes(1)
  expect(busy).toEqual([true])
  await finish('first')
  expect(results).toEqual(['first'])
  expect(busy).toEqual([true, false])
})

it('never reads while hidden, and catches up when the screen is shown again', async () => {
  const { refresher, load, finish, advance, timerSet } = setup()
  refresher.setActive(true)
  await finish('first')
  refresher.setActive(false)

  refresher.invalidate()
  advance(60_000)
  refresher.invalidate()
  expect(load).toHaveBeenCalledTimes(1)
  expect(timerSet()).toBe(false)

  refresher.setActive(true)
  expect(load).toHaveBeenCalledTimes(2)
})

it('reads again on every opening without waiting, even with no change reported', async () => {
  const { refresher, load, finish } = setup()
  refresher.setActive(true)
  await finish('first')
  refresher.setActive(false)
  // No time has passed: a saved training answer must still show at once.
  refresher.setActive(true)
  expect(load).toHaveBeenCalledTimes(2)
})

it('holds back the reads that follow changes: one per interval, however many changes', async () => {
  const { refresher, load, results, finish, advance } = setup(1000)
  refresher.setActive(true)
  await finish('first')

  advance(300)
  refresher.invalidate()
  refresher.invalidate()
  refresher.invalidate()
  expect(load).toHaveBeenCalledTimes(1)
  advance(699)
  expect(load).toHaveBeenCalledTimes(1)
  advance(1)
  expect(load).toHaveBeenCalledTimes(2)
  await finish('second')
  expect(results).toEqual(['first', 'second'])

  // Long after the last read a change is read at once.
  advance(5000)
  refresher.invalidate()
  expect(load).toHaveBeenCalledTimes(3)
})

it('drops a planned read when the screen is hidden before its time', async () => {
  const { refresher, load, finish, advance, timerSet } = setup(1000)
  refresher.setActive(true)
  await finish('first')
  refresher.invalidate()
  expect(timerSet()).toBe(true)

  refresher.setActive(false)
  expect(timerSet()).toBe(false)
  advance(5000)
  expect(load).toHaveBeenCalledTimes(1)
})

it('runs one read at a time, so an older result can never replace a newer one', async () => {
  const { refresher, load, results, busy, finish, advance } = setup(1000)
  refresher.setActive(true)
  // The data changes twice while the first read is still under way.
  refresher.invalidate()
  advance(5000)
  refresher.invalidate()
  expect(load).toHaveBeenCalledTimes(1)

  await finish('old')
  // The first result is shown, and one more read follows for what changed meanwhile.
  expect(results).toEqual(['old'])
  expect(load).toHaveBeenCalledTimes(2)
  await finish('new')
  expect(results).toEqual(['old', 'new'])
  expect(load).toHaveBeenCalledTimes(2)
  expect(busy).toEqual([true, true, false])
})

it('reads once more after a read that was under way when the screen was opened again', async () => {
  const { refresher, load, results, finish } = setup(1000)
  refresher.setActive(true)
  refresher.setActive(false)
  // Opened again before the first read ended: that read may be older than what changed since.
  refresher.setActive(true)
  expect(load).toHaveBeenCalledTimes(1)
  await finish('before')
  expect(load).toHaveBeenCalledTimes(2)
  await finish('after')
  expect(results).toEqual(['before', 'after'])
})

it('shows a result that arrives after the screen was hidden, and reads no further', async () => {
  const { refresher, load, results, finish } = setup()
  refresher.setActive(true)
  refresher.invalidate()
  refresher.setActive(false)
  await finish('late')
  expect(results).toEqual(['late'])
  expect(load).toHaveBeenCalledTimes(1)
})

it('passes nothing on after it is disposed', async () => {
  const { refresher, load, results, errors, finish, advance, timerSet } = setup()
  refresher.setActive(true)
  refresher.dispose()
  await finish('late')
  expect(results).toEqual([])
  expect(errors).toEqual([])

  refresher.invalidate()
  refresher.setActive(false)
  refresher.setActive(true)
  advance(60_000)
  expect(timerSet()).toBe(false)
  expect(load).toHaveBeenCalledTimes(1)
})

it('reports a failed read and tries again on the next change', async () => {
  const { refresher, load, results, errors, busy, fail, finish, advance } = setup(1000)
  refresher.setActive(true)
  const error = new Error('storage')
  await fail(error)
  // A rejection reaches its handler one turn later than a result.
  await Promise.resolve()
  expect(errors).toEqual([error])
  expect(busy).toEqual([true, false])

  advance(1000)
  refresher.invalidate()
  expect(load).toHaveBeenCalledTimes(2)
  await finish('again')
  expect(results).toEqual(['again'])
})

it('reads again at once when asked to, with no change and inside the interval', async () => {
  const { refresher, load, results, finish } = setup(1000)
  refresher.setActive(true)
  await finish('first')
  refresher.refresh()
  expect(load).toHaveBeenCalledTimes(2)
  // Asked again during that read: one more follows it.
  refresher.refresh()
  expect(load).toHaveBeenCalledTimes(2)
  await finish('second')
  expect(load).toHaveBeenCalledTimes(3)
  await finish('third')
  expect(results).toEqual(['first', 'second', 'third'])
})

it('does not read on request while hidden, but when it is shown', async () => {
  const { refresher, load } = setup(1000)
  refresher.refresh()
  expect(load).not.toHaveBeenCalled()
  refresher.setActive(true)
  expect(load).toHaveBeenCalledTimes(1)
})

it('uses real timers and a default interval when none are given', async () => {
  vi.useFakeTimers()
  try {
    const load = vi.fn(async () => 'x')
    const results: string[] = []
    const refresher = createRefresher({ load, onResult: (result) => results.push(result), onError: () => {} })
    refresher.setActive(true)
    await vi.advanceTimersByTimeAsync(0)
    refresher.invalidate()
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS - 1)
    expect(load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(load).toHaveBeenCalledTimes(2)
    expect(results).toEqual(['x', 'x'])
    refresher.dispose()
  } finally {
    vi.useRealTimers()
  }
})
