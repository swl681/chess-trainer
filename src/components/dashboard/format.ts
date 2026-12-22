/** How the Progress screen writes its numbers. */
import { shareText } from '../charts'

/** A whole number in the user's locale, for example "1,204". */
export function whole(value: number): string {
  return value.toLocaleString()
}

/** A number with its noun: "1 game", "12 games". */
export function count(value: number, one: string, many: string): string {
  return `${whole(value)} ${value === 1 ? one : many}`
}

/** A rate per game with one decimal in the user's locale, for example "2.4". */
export function rate(value: number): string {
  // Rounded first with halves up, so that it reads like the sentences of the statistics.
  const rounded = Math.round(value * 10 + Number.EPSILON) / 10
  return rounded.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}

/**
 * A part of a total as a whole percentage, for example "67%", by the rule of
 * the charts: a part above zero never reads "0%" and a part below the total
 * never reads "100%". Empty when the total is zero.
 */
export function percent(part: number, total: number): string {
  return shareText(part, total)
}
