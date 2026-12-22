// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createYielder } from './yieldToPage'

afterEach(() => {
  vi.useRealTimers()
})

describe('createYielder', () => {
  it('pauses only after the budget of work has been used', async () => {
    vi.useFakeTimers()
    let clock = 0
    const pause = createYielder(40, () => clock)
    const timers = () => vi.getTimerCount()

    clock = 39
    await pause()
    expect(timers()).toBe(0)

    clock = 40
    let resumed = false
    const paused = pause().then(() => (resumed = true))
    await Promise.resolve()
    expect(timers()).toBe(1)
    expect(resumed).toBe(false)

    // The work that follows the pause gets a full budget again.
    clock = 100
    await vi.runAllTimersAsync()
    await paused
    expect(resumed).toBe(true)
    clock = 139
    await pause()
    expect(timers()).toBe(0)
  })

  it('pauses far less often than once per step', async () => {
    vi.useFakeTimers()
    let clock = 0
    let pauses = 0
    const pause = createYielder(40, () => clock)
    for (let step = 0; step < 100; step++) {
      clock += 5
      const waiting = pause()
      if (vi.getTimerCount() > 0) {
        pauses++
        await vi.runAllTimersAsync()
      }
      await waiting
    }
    // 500 ms of work in 5 ms steps: a pause every 8 steps.
    expect(pauses).toBe(12)
  })
})
