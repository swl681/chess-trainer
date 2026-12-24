// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { MAX_GAPS, MAX_GAPS_PER_USER, tidyGaps, withoutSpan } from './importGaps'

const gap = (since: number, until: number, user = 'me') => ({ user, since, until })

describe('tidyGaps', () => {
  it('joins spans of one player that touch or overlap', () => {
    expect(tidyGaps([gap(50, 60), gap(1, 10), gap(11, 20), gap(15, 17), gap(5, 9, 'other')])).toEqual([
      gap(1, 20),
      gap(50, 60),
      gap(5, 9, 'other'),
    ])
  })

  it('drops what is no span of time', () => {
    const bad = [null, 7, {}, gap(-1, 5), gap(6, 5), gap(1.5, 5), gap(1, 1e15), gap(Number.NaN, 5), gap(0, Infinity)]
    expect(tidyGaps([...bad, gap(0, 0)])).toEqual([gap(0, 0)])
  })

  it('stays short, for one player without losing any time', () => {
    const many = Array.from({ length: 200 }, (_, i) => gap(i * 100, i * 100 + 5))
    const tidy = tidyGaps(many)
    expect(tidy).toHaveLength(MAX_GAPS_PER_USER)
    for (const one of many) expect(tidy.some((all) => all.since <= one.since && one.until <= all.until)).toBe(true)
    expect(tidyGaps(Array.from({ length: 300 }, (_, i) => gap(1, 2, `user${i}`)))).toHaveLength(MAX_GAPS)
  })
})

describe('withoutSpan', () => {
  it('takes a span out of the gaps of that player only', () => {
    const gaps = [gap(10, 30), gap(40, 50, 'other')]
    expect(withoutSpan(gaps, gap(10, 20))).toEqual([gap(21, 30), gap(40, 50, 'other')])
    expect(withoutSpan(gaps, gap(15, 20))).toEqual([gap(10, 14), gap(21, 30), gap(40, 50, 'other')])
    expect(withoutSpan(gaps, gap(0, 99))).toEqual([gap(40, 50, 'other')])
    expect(withoutSpan(gaps, gap(31, 99))).toEqual(gaps)
  })
})
