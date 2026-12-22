/**
 * Pure calculations for the charts: cleaning values, the y scale, shares and
 * where the labels of the x axis go. Nothing here touches the DOM.
 */

/**
 * The rule every chart uses for a value it cannot draw: a value that is not a
 * finite number (NaN, Infinity) or that is below zero counts as zero. The
 * charts show amounts and rates that start at zero, so nothing is lost.
 */
export function cleanValue(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** A number as text, with at most two decimal places. */
export function formatNumber(value: number): string {
  return cleanValue(value).toLocaleString(undefined, { maximumFractionDigits: 2 })
}

/** A y scale from zero up to a round number, with the values of its ticks. */
export interface Scale {
  /** The top of the scale, never below the largest value and never zero. */
  max: number
  /** The tick values from zero to `max`, in order. */
  ticks: number[]
}

/**
 * A scale from zero to a round number at or above `dataMax`, with about
 * `targetTicks` steps of 1, 2, 2.5 or 5 times a power of ten. With nothing
 * above zero the scale runs from 0 to 1, so that a division by it is safe.
 */
export function niceScale(dataMax: number, targetTicks = 4): Scale {
  const max = cleanValue(dataMax)
  if (max === 0) return { max: 1, ticks: [0, 1] }
  const rough = max / Math.max(1, Math.floor(cleanValue(targetTicks)))
  const power = 10 ** Math.floor(Math.log10(rough))
  const fraction = rough / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
  const step = nice * power
  const steps = Math.ceil(max / step - 1e-9)
  const top = steps * step
  if (!Number.isFinite(top) || !(step > 0)) return { max, ticks: [0, max] }
  const ticks: number[] = []
  for (let i = 0; i <= steps; i++) ticks.push(Number((i * step).toPrecision(12)))
  return { max: ticks[ticks.length - 1], ticks }
}

/** How far along a scale a value is, from 0 to 1. Never NaN. */
export function fraction(value: number, max: number): number {
  const top = cleanValue(max)
  if (top === 0) return 0
  return Math.min(1, cleanValue(value) / top)
}

/**
 * One value as a share of a total, as text: "25%". A share above zero that
 * rounds to nothing is "<1%". Without a total above zero there is no share
 * and the text is empty.
 */
export function shareText(value: number, total: number): string {
  const whole = cleanValue(total)
  if (whole === 0) return ''
  const percent = (cleanValue(value) / whole) * 100
  if (percent > 0 && percent < 0.5) return '<1%'
  return `${Math.round(percent)}%`
}

/**
 * The parts of one whole as whole percentages that add up to exactly 100
 * (largest remainder method), so shares shown side by side never sum to 99
 * or 101. All zeros when there is nothing to share out.
 */
export function wholeShares(values: readonly number[]): number[] {
  const clean = values.map(cleanValue)
  const max = Math.max(0, ...clean)
  if (max === 0) return clean.map(() => 0)
  // Dividing by the largest value first keeps a sum of huge values finite.
  const scaled = clean.map((value) => value / max)
  const sum = scaled.reduce((a, b) => a + b, 0)
  const exact = scaled.map((value) => (value / sum) * 100)
  const shares = exact.map(Math.floor)
  let left = 100 - shares.reduce((a, b) => a + b, 0)
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    // The sort is stable, so equal remainders go to the earlier part.
    .sort((a, b) => b.rest - a.rest)
  for (const { index } of order) {
    if (left <= 0) break
    shares[index] += 1
    left -= 1
  }
  return shares
}

/** A rough width of a line of text in pixels, erring on the wide side. */
export function estimateTextWidth(text: string, fontSize = 12): number {
  return text.length * fontSize * 0.6
}

/** Where the points of a series sit from left to right, evenly spaced. */
export function pointXs(count: number, left: number, right: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [(left + right) / 2]
  const step = (right - left) / (count - 1)
  return Array.from({ length: count }, (_, i) => left + i * step)
}

/** A label of the x axis that is shown, and where its middle goes. */
export interface PlacedLabel {
  /** Which point the label belongs to. */
  index: number
  /** The x of the middle of the label, moved inwards to stay in bounds. */
  x: number
}

/** The middle of a label of the given width, kept between the bounds. */
export function clampCentre(x: number, width: number, min: number, max: number): number {
  const half = width / 2
  if (max - min <= width) return (min + max) / 2
  return Math.min(max - half, Math.max(min + half, x))
}

/**
 * Chooses which x labels to show so that none overlap. All of them when they
 * fit, otherwise every second, third and so on, always with the first and the
 * last. When even that is too crowded only the first and the last are shown.
 *
 * @param xs the x of each point
 * @param widths the width of each label
 * @param min the left edge that labels must stay inside
 * @param max the right edge that labels must stay inside
 * @param gap the least room between two labels
 */
export function layoutXLabels(
  xs: readonly number[],
  widths: readonly number[],
  min: number,
  max: number,
  gap = 8,
): PlacedLabel[] {
  const count = Math.min(xs.length, widths.length)
  if (count === 0) return []
  const place = (index: number): PlacedLabel => ({ index, x: clampCentre(xs[index], widths[index], min, max) })
  if (count === 1) return [place(0)]
  const last = count - 1
  const clear = (a: PlacedLabel, b: PlacedLabel) => b.x - widths[b.index] / 2 - (a.x + widths[a.index] / 2) >= gap
  for (let stride = 1; stride < last; stride++) {
    const indexes: number[] = []
    for (let i = 0; i < last; i += stride) indexes.push(i)
    let placed = [...indexes.map(place), place(last)]
    // The one before the last gives way when the last would run into it.
    if (placed.length > 2 && !clear(placed[placed.length - 2], placed[placed.length - 1])) {
      placed = [...placed.slice(0, -2), placed[placed.length - 1]]
    }
    if (placed.every((label, i) => i === 0 || clear(placed[i - 1], label))) return placed
  }
  return [place(0), place(last)]
}

/** A point that a value label must keep clear of. */
export interface Obstacle {
  x: number
  y: number
}

/**
 * Where the baseline of a value label goes: above its point when that spot is
 * free, otherwise below it, otherwise nowhere (null) and the label is left
 * out. A spot is free when no other point sits in it and it is inside the
 * plot, between `ceiling` and `floor`.
 *
 * @param x the middle of the label
 * @param y the y of the point the label belongs to
 * @param width the width of the label
 * @param obstacles the other points of the chart
 * @param ceiling the highest y a label may reach
 * @param floor the lowest y a label may reach
 */
export function valueLabelBaseline(
  x: number,
  y: number,
  width: number,
  obstacles: readonly Obstacle[],
  ceiling: number,
  floor: number,
): number | null {
  const height = 12
  const reach = 7
  const free = (baseline: number) =>
    baseline - height >= ceiling &&
    baseline + 3 <= floor &&
    obstacles.every(
      (dot) =>
        dot.x + reach <= x - width / 2 ||
        dot.x - reach >= x + width / 2 ||
        dot.y + reach <= baseline - height ||
        dot.y - reach >= baseline + 3,
    )
  const above = y - 10
  const below = y + 20
  return free(above) ? above : free(below) ? below : null
}
