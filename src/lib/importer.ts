import { emptySummary, type ImportSummary, type StoredGame } from './game'
import { fetchLichessGames, toStoredGame, type FetchGamesOptions } from './lichess'
import { gameFromPgn, splitPgn } from './pgnFile'
import type { GameStore } from './store'

const BATCH_SIZE = 50

export interface LichessImportOptions {
  store: GameStore
  username: string
  /**
   * `latest` fetches games newer than the ones already stored, or the most
   * recent games on a first import. `older` fetches games from before the
   * oldest stored one.
   */
  mode: 'latest' | 'older'
  /** Most games to fetch on a first import or when loading older games. */
  max?: number
  signal?: AbortSignal
  onProgress?: (summary: ImportSummary) => void
  fetchImpl?: typeof fetch
}

/**
 * Imports a user's games from Lichess into the store. Games are saved in
 * batches, so an interrupted import keeps what it has downloaded so far.
 */
export async function importFromLichess({
  store,
  username,
  mode,
  max,
  signal,
  onProgress,
  fetchImpl,
}: LichessImportOptions): Promise<ImportSummary> {
  const name = username.trim()
  const range = await store.importedRange(name)

  // Each window is fetched in the order that keeps the stored games one
  // unbroken span of time when a download stops part way: newest first when
  // going back in time, oldest first when catching up. The next import can
  // then continue from the edge of what is stored without leaving a gap.
  const window: FetchGamesOptions = {}
  if (mode === 'older' && range) {
    window.until = range.oldest - 1
    window.max = max
  } else if (range) {
    window.since = range.newest + 1
    window.sort = 'dateAsc'
  } else {
    window.max = max
  }

  // Restoring a backup can leave a gap between the games from the two sides.
  // Catching up fills it first. A gap that was not fetched to its end stays
  // on the list, and the next import fetches it again.
  const gaps = mode === 'latest' ? await store.listImportGaps(name) : []

  const summary = emptySummary()
  let batch: StoredGame[] = []

  const save = async () => {
    if (batch.length === 0) return
    const { added, duplicates } = await store.addGames(batch)
    summary.added += added
    summary.duplicates += duplicates
    batch = []
    onProgress?.({ ...summary })
  }

  const download = async (options: FetchGamesOptions) => {
    try {
      for await (const raw of fetchLichessGames(name, { ...options, signal, fetchImpl })) {
        const game = toStoredGame(raw, name)
        if (game) batch.push(game)
        else summary.skipped++
        if (batch.length >= BATCH_SIZE) await save()
      }
    } finally {
      await save()
    }
  }

  for (const gap of gaps) {
    await download({ since: gap.since, until: gap.until, sort: 'dateAsc' })
    await store.closeImportGap(gap)
  }
  await download(window)
  return summary
}

/**
 * Imports every game in the text of a PGN file into the store.
 *
 * @param username The user's name in the file, used to work out which side
 *   they played. A game stored earlier without a known side gets it now.
 */
export async function importFromPgn(store: GameStore, text: string, username?: string): Promise<ImportSummary> {
  const summary = emptySummary()
  const games: StoredGame[] = []
  for (const pgn of splitPgn(text)) {
    const outcome = gameFromPgn(pgn, username)
    if (outcome.kind === 'game') games.push(outcome.game)
    else summary[outcome.kind]++
  }
  return { ...summary, ...(await store.addGames(games)) }
}
