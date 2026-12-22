// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  clampCentre,
  cleanValue,
  decimalsForStep,
  exactShares,
  formatDecimals,
  formatFigure,
  truncateText,
  estimateTextWidth,
  formatNumber,
  fraction,
  layoutXLabels,
  niceScale,
  pointXs,
  shareText,
  valueLabelBaseline,
  wholeShares,
} from './scale'

describe('cleanValue', () => {
  it('keeps finite values above zero', () => {
    expect(cleanValue(2.5)).toBe(2.5)
    expect(cleanValue(0)).toBe(0)
  })

  it('counts negative and non-finite values as zero', () => {
    for (const value of [-1, NaN, Infinity, -Infinity]) expect(cleanValue(value)).toBe(0)
  })
})

describe('formatNumber', () => {
  it('shows at most two decimal places', () => {
    expect(formatNumber(2.125)).toMatch(/^2\.1[23]$/)
    expect(formatNumber(18)).toBe('18')
    expect(formatNumber(NaN)).toBe('0')
  })
})

describe('niceScale', () => {
  it('starts at zero and ends on a round number at or above the largest value', () => {
    expect(niceScale(2.4)).toEqual({ max: 3, ticks: [0, 1, 2, 3] })
    expect(niceScale(2)).toEqual({ max: 2, ticks: [0, 0.5, 1, 1.5, 2] })
    expect(niceScale(18)).toEqual({ max: 20, ticks: [0, 5, 10, 15, 20] })
    expect(niceScale(100)).toEqual({ max: 100, ticks: [0, 25, 50, 75, 100] })
    expect(niceScale(0.07).ticks).toEqual([0, 0.02, 0.04, 0.06, 0.08])
  })

  it('keeps the number of ticks small for any value', () => {
    for (const value of [0.003, 0.9, 1, 3, 7, 11, 49, 51, 999, 123456, 1e12, 1e300, Number.MAX_VALUE]) {
      const { max, ticks } = niceScale(value)
      expect(ticks[0]).toBe(0)
      expect(max).toBeGreaterThanOrEqual(value)
      expect(Number.isFinite(max)).toBe(true)
      expect(ticks.length).toBeGreaterThanOrEqual(2)
      expect(ticks.length).toBeLessThanOrEqual(7)
      expect(ticks.every(Number.isFinite)).toBe(true)
    }
  })

  it('gives a scale from 0 to 1 when there is nothing above zero', () => {
    for (const value of [0, -5, NaN, Infinity]) expect(niceScale(value)).toEqual({ max: 1, ticks: [0, 1] })
  })

  it('survives a target of no ticks', () => {
    expect(niceScale(10, 0).ticks.every(Number.isFinite)).toBe(true)
    expect(niceScale(10, NaN).ticks.every(Number.isFinite)).toBe(true)
  })
})

describe('fraction', () => {
  it('is the value over the top of the scale, from 0 to 1', () => {
    expect(fraction(5, 20)).toBe(0.25)
    expect(fraction(30, 20)).toBe(1)
  })

  it('is never NaN', () => {
    expect(fraction(0, 0)).toBe(0)
    expect(fraction(NaN, 10)).toBe(0)
    expect(fraction(5, NaN)).toBe(0)
    expect(fraction(-3, 10)).toBe(0)
  })
})

describe('shareText', () => {
  it('rounds to a whole percentage', () => {
    expect(shareText(18, 71)).toBe('25%')
    expect(shareText(71, 71)).toBe('100%')
    expect(shareText(0, 71)).toBe('0%')
  })

  it('does not round a small share down to nothing', () => {
    expect(shareText(1, 1000)).toBe('<1%')
  })

  it('does not call a part everything', () => {
    expect(shareText(199, 200)).toBe('>99%')
    expect(shareText(999, 1000)).toBe('>99%')
    expect(shareText(99, 100)).toBe('99%')
    expect(shareText(200, 200)).toBe('100%')
  })

  it('takes a value above the total to be all of it', () => {
    expect(shareText(250, 200)).toBe('100%')
  })

  it('is empty without a total above zero', () => {
    expect(shareText(3, 0)).toBe('')
    expect(shareText(3, NaN)).toBe('')
  })
})

describe('wholeShares', () => {
  it('adds up to exactly 100', () => {
    expect(wholeShares([1, 1, 35])).toEqual([3, 3, 94])
    expect(wholeShares([1, 1, 1])).toEqual([34, 33, 33])
    expect(wholeShares([5])).toEqual([100])
  })

  it('is all zeros when there is nothing to share out', () => {
    expect(wholeShares([0, 0])).toEqual([0, 0])
    expect(wholeShares([])).toEqual([])
    expect(wholeShares([NaN, -2])).toEqual([0, 0])
  })

  it('stays finite for huge values', () => {
    const shares = wholeShares([Number.MAX_VALUE, Number.MAX_VALUE, 1])
    expect(shares).toEqual([49, 50, 1])
  })

  it('gives every part above zero at least 1, taken from the largest', () => {
    expect(wholeShares([1, 999])).toEqual([1, 99])
    expect(wholeShares([1, 1, 100000])).toEqual([1, 1, 98])
    expect(wholeShares([0, 1, 999])).toEqual([0, 1, 99])
  })

  it('works for values below 1', () => {
    expect(wholeShares([0.1, 0.2])).toEqual([33, 67])
    expect(wholeShares([0.5])).toEqual([100])
  })
})

describe('exactShares', () => {
  it('adds up to 1 whatever the size of the values', () => {
    for (const values of [[0.1, 0.2], [0.5], [1, 1, 35], [Number.MAX_VALUE, Number.MAX_VALUE]]) {
      expect(exactShares(values).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
    }
    expect(exactShares([0.5])).toEqual([1])
    expect(exactShares([0, NaN, -1])).toEqual([0, 0, 0])
  })
})

describe('decimalsForStep', () => {
  it('is the number of places it takes to write the step', () => {
    expect(decimalsForStep(5)).toBe(0)
    expect(decimalsForStep(1)).toBe(0)
    expect(decimalsForStep(0.5)).toBe(1)
    expect(decimalsForStep(2.5)).toBe(1)
    expect(decimalsForStep(0.25)).toBe(2)
    expect(decimalsForStep(0.005)).toBe(3)
    expect(decimalsForStep(0.00025)).toBe(5)
    expect(decimalsForStep(25000)).toBe(0)
  })

  it('is zero for a step that is not a positive number', () => {
    for (const step of [0, -1, NaN, Infinity]) expect(decimalsForStep(step)).toBe(0)
  })

  it('makes every tick of a scale read differently', () => {
    for (const max of [0.02, 0.003, 0.9, 2, 2.4, 7, 49, 0.00012, 1e-9]) {
      const { ticks } = niceScale(max)
      const decimals = decimalsForStep(ticks[1] - ticks[0])
      const texts = ticks.map((tick) => formatDecimals(tick, decimals))
      expect(new Set(texts).size).toBe(texts.length)
    }
  })
})

describe('formatDecimals', () => {
  it('writes at most the given number of places', () => {
    expect(formatDecimals(0.015, 3)).toBe('0.015')
    expect(formatDecimals(0.01, 3)).toBe('0.01')
    expect(formatDecimals(2.94, 1)).toBe('2.9')
    expect(formatDecimals(2, NaN)).toBe('2')
  })
})

describe('formatFigure', () => {
  it('keeps a negative number, with a real minus sign', () => {
    expect(formatFigure(-3.5)).toBe('\u22123.5')
    expect(formatFigure(-0.001)).toBe('0')
    expect(formatFigure(18)).toBe('18')
    expect(formatFigure(2.125)).toMatch(/^2\.1[23]$/)
  })

  it('is n/a for a value that is not a finite number', () => {
    for (const value of [NaN, Infinity, -Infinity]) expect(formatFigure(value)).toBe('n/a')
  })
})

describe('truncateText', () => {
  it('leaves a text that fits alone', () => {
    expect(truncateText('Games 1 to 10', 80, 100)).toBe('Games 1 to 10')
  })

  it('cuts a text that does not fit and ends it with an ellipsis', () => {
    const cut = truncateText('A very long name for a group of games', 370, 100)
    expect(cut.endsWith('\u2026')).toBe(true)
    expect(cut.length).toBeLessThanOrEqual(10)
    expect('A very long name for a group of games'.startsWith(cut.slice(0, -1))).toBe(true)
  })

  it('is only an ellipsis when there is no room', () => {
    expect(truncateText('Games', 50, 0)).toBe('\u2026')
    expect(truncateText('Games', 50, NaN)).toBe('\u2026')
  })
})

describe('pointXs', () => {
  it('spreads the points evenly from edge to edge', () => {
    expect(pointXs(3, 10, 110)).toEqual([10, 60, 110])
    expect(pointXs(1, 10, 110)).toEqual([60])
    expect(pointXs(0, 10, 110)).toEqual([])
  })
})

describe('clampCentre', () => {
  it('moves a label inwards so that it stays in bounds', () => {
    expect(clampCentre(5, 40, 0, 300)).toBe(20)
    expect(clampCentre(298, 40, 0, 300)).toBe(280)
    expect(clampCentre(150, 40, 0, 300)).toBe(150)
  })

  it('centres a label that is wider than the room', () => {
    expect(clampCentre(10, 500, 0, 300)).toBe(150)
  })
})

describe('layoutXLabels', () => {
  const overlaps = (placed: { index: number; x: number }[], widths: number[]) =>
    placed.some((label, i) => i > 0 && label.x - widths[label.index] / 2 < placed[i - 1].x + widths[placed[i - 1].index] / 2)

  it('shows every label when they fit', () => {
    const xs = pointXs(4, 40, 300)
    const widths = [60, 60, 60, 60]
    expect(layoutXLabels(xs, widths, 0, 320).map((label) => label.index)).toEqual([0, 1, 2, 3])
  })

  it('thins the labels out when they are crowded, keeping the first and the last', () => {
    const xs = pointXs(12, 40, 300)
    const widths = xs.map(() => 30)
    const placed = layoutXLabels(xs, widths, 0, 320)
    expect(placed[0].index).toBe(0)
    expect(placed[placed.length - 1].index).toBe(11)
    expect(placed.length).toBeLessThan(12)
    expect(placed.length).toBeGreaterThan(2)
    expect(overlaps(placed, widths)).toBe(false)
  })

  it('falls back to the first and the last', () => {
    const xs = pointXs(30, 40, 300)
    const widths = xs.map(() => 150)
    const placed = layoutXLabels(xs, widths, 0, 320)
    expect(placed.map((label) => label.index)).toEqual([0, 29])
    expect(overlaps(placed, widths)).toBe(false)
  })

  it('keeps every label inside the bounds', () => {
    const xs = pointXs(4, 40, 300)
    const widths = [80, 80, 80, 80]
    for (const { index, x } of layoutXLabels(xs, widths, 0, 320)) {
      expect(x - widths[index] / 2).toBeGreaterThanOrEqual(0)
      expect(x + widths[index] / 2).toBeLessThanOrEqual(320)
    }
  })

  it('shows only the last label when even two do not fit', () => {
    const placed = layoutXLabels([40, 300], [200, 200], 0, 320)
    expect(placed.map((label) => label.index)).toEqual([1])
    const many = layoutXLabels(pointXs(5, 40, 300), [200, 200, 200, 200, 200], 0, 320)
    expect(many.map((label) => label.index)).toEqual([4])
  })

  it('handles none, one and two points', () => {
    expect(layoutXLabels([], [], 0, 320)).toEqual([])
    expect(layoutXLabels([160], [50], 0, 320)).toEqual([{ index: 0, x: 160 }])
    expect(layoutXLabels([40, 300], [50, 50], 0, 320).map((label) => label.index)).toEqual([0, 1])
  })
})

describe('estimateTextWidth', () => {
  it('grows with the text and the font size', () => {
    expect(estimateTextWidth('')).toBe(0)
    expect(estimateTextWidth('abcd', 10)).toBe(24)
  })
})

describe('valueLabelBaseline', () => {
  it('puts the label above its point when nothing is in the way', () => {
    expect(valueLabelBaseline(100, 80, 20, [{ x: 160, y: 60 }], 0, 174)).toBe(70)
  })

  it('goes below when another point sits above', () => {
    expect(valueLabelBaseline(100, 80, 20, [{ x: 100, y: 64 }], 0, 174)).toBe(100)
  })

  it('goes below when above would leave the plot', () => {
    expect(valueLabelBaseline(100, 15, 20, [], 0, 174)).toBe(35)
  })

  it('gives up when both spots are taken', () => {
    const obstacles = [
      { x: 100, y: 64 },
      { x: 104, y: 96 },
    ]
    expect(valueLabelBaseline(100, 80, 20, obstacles, 0, 174)).toBeNull()
  })

  it('does not go below the floor of the plot', () => {
    expect(valueLabelBaseline(100, 170, 20, [{ x: 100, y: 156 }], 0, 174)).toBeNull()
  })
})
