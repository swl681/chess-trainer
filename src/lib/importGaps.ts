/**
 * A span of time whose games were not downloaded for a Lichess username. An
 * import only looks before and after the games it has. When a backup is
 * restored onto a device with other games, there can be games missing in
 * between. The span is remembered and a later import fetches it.
 */
export interface ImportGap {
  /** Lowercased Lichess username. */
  user: string
  /** The first moment of the span, in milliseconds since the epoch. */
  since: number
  /** The last moment of the span. */
  until: number
}

/** The latest moment a gap can hold: far off, but one that Lichess can read. */
export const LATEST_GAP_TIME = Date.UTC(2200, 0, 1)

/** The most gaps that are remembered for one player. */
export const MAX_GAPS_PER_USER = 20

/** The most gaps that are remembered in all. */
export const MAX_GAPS = 100

function isGap(value: unknown): value is ImportGap {
  if (typeof value !== 'object' || value === null) return false
  const { user, since, until } = value as Partial<ImportGap>
  return (
    typeof user === 'string' &&
    Number.isInteger(since) &&
    Number.isInteger(until) &&
    0 <= since! &&
    since! <= until! &&
    until! <= LATEST_GAP_TIME
  )
}

/**
 * Brings a list of gaps in order: spans that make no sense are dropped, spans
 * of one player that touch or overlap become one, and each player's are
 * sorted by time. With more than `MAX_GAPS_PER_USER` for a player, the spans
 * closest to each other are joined. That fetches some games twice, which does
 * no harm, and loses none.
 */
export function tidyGaps(gaps: readonly unknown[]): ImportGap[] {
  const byUser = new Map<string, ImportGap[]>()
  for (const gap of gaps.filter(isGap).sort((a, b) => a.since - b.since)) {
    const list = byUser.get(gap.user) ?? []
    byUser.set(gap.user, list)
    const last = list.at(-1)
    if (last && gap.since <= last.until + 1) last.until = Math.max(last.until, gap.until)
    else list.push({ user: gap.user, since: gap.since, until: gap.until })
  }
  for (const list of byUser.values()) {
    while (list.length > MAX_GAPS_PER_USER) {
      let closest = 1
      for (let i = 2; i < list.length; i++) {
        if (list[i].since - list[i - 1].until < list[closest].since - list[closest - 1].until) closest = i
      }
      list[closest - 1].until = list[closest].until
      list.splice(closest, 1)
    }
  }
  return [...byUser.values()].flat().slice(0, MAX_GAPS)
}

/** The gaps without the time from `done.since` to `done.until` of that player. */
export function withoutSpan(gaps: readonly ImportGap[], done: ImportGap): ImportGap[] {
  return tidyGaps(
    gaps.flatMap((gap) =>
      gap.user !== done.user || gap.until < done.since || gap.since > done.until
        ? [gap]
        : [
            { ...gap, until: done.since - 1 },
            { ...gap, since: done.until + 1 },
          ],
    ),
  )
}
