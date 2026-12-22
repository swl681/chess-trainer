import type { GameStore, StoredAnalysis } from '../../lib/store'
import { dashboardStats, type DashboardStats } from '../../lib/stats'

/**
 * Reads what the statistics need from storage and works them out for the
 * time `now`. The statistics read two things of an analysis: the game it
 * belongs to and whether it failed. So the analyses are not loaded: each is
 * stood in for by a record with only those two.
 */
export async function loadDashboardStats(store: GameStore, now: number = Date.now()): Promise<DashboardStats> {
  const { games, analyses, mistakes, cards } = await store.readStatsRecords()
  return dashboardStats({
    games,
    // Only `gameId` and `error` are read (see `prepare` of the statistics).
    analyses: analyses.map(
      ({ gameId, failed }) => (failed ? { gameId, error: 'failed' } : { gameId }) as StoredAnalysis,
    ),
    mistakes,
    cards,
    now,
  })
}
