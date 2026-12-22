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

/** A number as text, with at most two decimal places. For amounts: see `cleanValue`. */
export function formatNumber(value: number): string {
  return formatDecimals(value, 2)
}

/** A number as text with at most the given number of decimal places. For amounts: see `cleanValue`. */
export function formatDecimals(value: number, decimals: number): string {
  const places = Math.min(20, Math.max(0, Math.floor(cleanValue(decimals))))
  return cleanValue(value).toLocaleString(undefined, { maximumFractionDigits: places })
}

/**
 * A headline number as text. Unlike an amount that a bar shows, it may be
 * below zero: that is written with a real minus sign. A value that is not a
 * finite number is "n/a".
 */
export function formatFigure(value: number): string {
  if (!Number.isFinite(value)) return 'n/a'
  const text = Math.abs(value).toLocaleString(undefined, { maximumFractionDigits: 2 })
  return value < 0 && text !== '0' ? `\u2212${text}` : text
}

/**
 * How many decimal places it takes to write a tick step exactly, so that two
 * ticks next to each other never print the same text: 0 for a step of 5, 1
 * for 0.5, 3 for 0.025. At most 20.
 */
export function decimalsForStep(step: number): number {
  const clean = cleanValue(step)
  if (clean === 0) return 0
  for (let decimals = 0; decimals < 20; decimals++) {
    const shifted = clean * 10 ** decimals
    if (Math.abs(shifted - Math.round(shifted)) < 1e-6 * shifted) return decimals
  }
  return 20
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
 * rounds to nothing is "<1%", and a value below the total never reads as
 * everything: it is ">99%" at most. A value at or above the total is "100%"
 * (a value above the total is taken to be all of it). Without a total above
 * zero there is no share and the text is empty.
 */
export function shareText(value: number, total: number): string {
  const whole = cleanValue(total)
  if (whole === 0) return ''
  const part = cleanValue(value)
  if (part >= whole) return '100%'
  const percent = (part / whole) * 100
  if (percent > 0 && percent < 0.5) return '<1%'
  if (percent >= 99.5) return '>99%'
  return `${Math.round(percent)}%`
}

/**
 * The parts of one whole as fractions from 0 to 1 that add up to 1. All
 * zeros when there is nothing to share out. Safe for huge values.
 */
export function exactShares(values: readonly number[]): number[] {
  const clean = values.map(cleanValue)
  const max = Math.max(0, ...clean)
  if (max === 0) return clean.map(() => 0)
  // Dividing by the largest value first keeps a sum of huge values finite.
  const scaled = clean.map((value) => value / max)
  const sum = scaled.reduce((a, b) => a + b, 0)
  return scaled.map((value) => value / sum)
}

/**
 * The parts of one whole as whole percentages that add up to exactly 100
 * (largest remainder method), so shares shown side by side never sum to 99
 * or 101. A part above zero is never rounded down to nothing: it gets at
 * least 1, taken from the largest part, so that no part reads as 100 while
 * another part exists. All zeros when there is nothing to share out. With
 * more than 100 parts above zero the sum can not stay at 100.
 */
export function wholeShares(values: readonly number[]): number[] {
  const exact = exactShares(values).map((share) => share * 100)
  if (exact.every((value) => value === 0)) return exact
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
  for (let index = 0; index < shares.length; index++) {
    if (exact[index] > 0 && shares[index] === 0) {
      const largest = shares.indexOf(Math.max(...shares))
      if (shares[largest] > 1) shares[largest] -= 1
      shares[index] = 1
    }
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
 * last. When even that is too crowded only the first and the last are shown,
 * and when those two run into each other only the last.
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
  for (let stride = 1; stride <= last; stride++) {
    const indexes: number[] = []
    for (let i = 0; i < last; i += stride) indexes.push(i)
    let placed = [...indexes.map(place), place(last)]
    // The one before the last gives way when the last would run into it.
    if (placed.length > 2 && !clear(placed[placed.length - 2], placed[placed.length - 1])) {
      placed = [...placed.slice(0, -2), placed[placed.length - 1]]
    }
    if (placed.every((label, i) => i === 0 || clear(placed[i - 1], label))) return placed
  }
  const ends = [place(0), place(last)]
  return clear(ends[0], ends[1]) ? ends : [ends[1]]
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

/**
 * A text cut short to fit a width, ending in an ellipsis. The cut is worked
 * out from the width of the whole text, so it is close, not exact.
 *
 * @param text the text
 * @param width the width of the whole text
 * @param room the width it has to fit in
 */
export function truncateText(text: string, width: number, room: number): string {
  const space = cleanValue(room)
  if (width <= space) return text
  const keep = Math.floor((text.length * space) / width) - 2
  return !(keep >= 1) ? '\u2026' : `${text.slice(0, keep).trimEnd()}\u2026`
}
