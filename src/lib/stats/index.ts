/**
 * Statistics for the dashboard: pure, synchronous functions from arrays of
 * stored records to plain numbers with labels. See `types.ts` for what they
 * return.
 */
import { byClockOf, byLabelOf, byMoveNumberOf, byPhaseOf, bySpeedOf, overviewOf } from './gameStats'
import { headline } from './headline'
import { prepare } from './prepare'
import { training } from './training'
import { trendOf } from './trend'
import type { DashboardInput, DashboardStats } from './types'

export {
  AMPLE_CLOCK_SECONDS,
  LOW_CLOCK_SECONDS,
  SPEED_KEY_PREFIX,
  byClock,
  byLabel,
  byMoveNumber,
  byPhase,
  bySpeed,
  clockKey,
  moveNumber,
  overview,
} from './gameStats'
export {
  CLOCK_SHARE_PERCENT,
  FLAT_ABSOLUTE,
  FLAT_RELATIVE,
  MIN_CLOCK_BLUNDERS,
  MIN_TOP_LABEL_COUNT,
  headline,
  type HeadlineSource,
} from './headline'
export { OTHER_KEY, UNKNOWN_KEY, formatRate } from './labels'
export { training } from './training'
export { DEFAULT_TREND_GROUP_SIZE, trend, type TrendOptions } from './trend'
export type * from './types'

/**
 * Everything the dashboard shows, in one call. The stored records are
 * sorted into games and moves once and every statistic is counted from that.
 */
export function dashboardStats(input: DashboardInput): DashboardStats {
  const prepared = prepare(input)
  const byLabel = byLabelOf(prepared)
  const byClock = byClockOf(prepared)
  const trend = trendOf(prepared, { groupSize: input.trendGroupSize })
  return {
    overview: overviewOf(prepared),
    byLabel,
    byPhase: byPhaseOf(prepared),
    bySpeed: bySpeedOf(prepared),
    byMoveNumber: byMoveNumberOf(prepared),
    byClock,
    trend,
    headline: headline({ byLabel, byClock, trend }),
    training: training(input.cards, input.now),
  }
}
