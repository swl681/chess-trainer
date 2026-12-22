import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, expect, it } from 'vitest'
import { dashboardStats } from '../../lib/stats'
import { DAY_MS, card, sevenGames } from '../../lib/stats/testHelpers'
import { GameStore, type StoredAnalysis } from '../../lib/store'
import { loadDashboardStats } from './loadStats'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

async function storeSevenGames(store: GameStore) {
  const source = sevenGames()
  await store.addGames([...source.games])
  for (const analysis of source.analyses) {
    const played = source.games.find((game) => game.id === analysis.gameId)?.playedAt ?? 0
    // Evaluations as a real analysis holds them: the statistics must not need them.
    await store.saveAnalysis(
      { ...(analysis as StoredAnalysis), evals: Array.from({ length: 80 }, () => ({ cp: 20, best: 'e2e4', pv: ['e2e4', 'e7e5'] })) },
      played,
      source.mistakes.filter((mistake) => mistake.gameId === analysis.gameId),
    )
  }
  const cards = [card('find-better-move:g1:4', { reviews: 3, lapses: 1, lastReviewedAt: 5 * DAY_MS, intervalDays: 2 })]
  await store.putCards(cards)
  return { source, cards }
}

it('gives the same numbers as the statistics over the full stored records', async () => {
  const store = await GameStore.open()
  const { source, cards } = await storeSevenGames(store)
  const now = 6 * DAY_MS

  const loaded = await loadDashboardStats(store, now)
  expect(loaded).toEqual(dashboardStats({ ...source, cards, now }))
  // Spot checks by hand: four games count, with three blunders and three mistakes.
  expect(loaded.overview.games).toEqual({ stored: 7, analysed: 4, sideUnknown: 1, failed: 1, notAnalysed: 1 })
  expect(loaded.overview).toMatchObject({ blunders: 3, mistakes: 3, gamesWithBlunder: 2 })
  expect(loaded.training.reviewedLast7Days).toBe(1)
  store.close()
})

it('reads the analyses as keys only: which games have one and which failed', async () => {
  const store = await GameStore.open()
  await storeSevenGames(store)

  const records = await store.readStatsRecords()
  expect([...records.analyses].sort((a, b) => a.gameId.localeCompare(b.gameId))).toEqual([
    { gameId: 'g1', failed: false },
    { gameId: 'g2', failed: false },
    { gameId: 'g3', failed: false },
    { gameId: 'g4', failed: false },
    { gameId: 'g5', failed: true },
    { gameId: 'g7', failed: false },
  ])
  expect(JSON.stringify(records.analyses)).not.toContain('evals')
  expect(records.games.map((game) => game.id).sort()).toEqual(['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7'])
  expect(records.mistakes).toHaveLength(12)
  expect(records.cards).toHaveLength(1)
  store.close()
})

it('gives empty numbers for an empty store', async () => {
  const store = await GameStore.open()
  const loaded = await loadDashboardStats(store, 0)
  expect(loaded.overview.games.stored).toBe(0)
  expect(loaded.training.summary.total).toBe(0)
  store.close()
})
