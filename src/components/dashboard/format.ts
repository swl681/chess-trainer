/** How the Progress screen writes its numbers. */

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

/** A share from 0 to 1 as a whole percentage, for example "67%". */
export function percent(share: number): string {
  return `${Math.round(share * 100).toLocaleString()}%`
}
