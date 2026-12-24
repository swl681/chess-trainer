import { emptySummary, type ImportSummary, type StoredGame } from './game'
import type { ImportGap } from './importGaps'
import { fetchLichessGames, LichessError, toStoredGame, type FetchGamesOptions } from './lichess'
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
  /**
   * Most games to fetch on a first import or when loading older games.
   * Catching up fetches all new games. What they leave of this number is
   * used for the gaps, see `ImportGap`.
   */
  max?: number
  signal?: AbortSignal
  onProgress?: (summary: ImportSummary) => void
  fetchImpl?: typeof fetch
}

/**
 * Imports a user's games from Lichess into the store. Games are saved in
 * batches, so an interrupted import keeps what it has downloaded so far.
 *
 * Restoring a backup can leave a gap between the games from the two sides.
 * A `latest` import works on the gaps once the new games are in, the newest
 * gap first. Each saved batch shortens the gap, so the next import goes on
 * from there. A gap that cannot be downloaded never fails the import: it is
 * reported in `gapLeft` and kept for the next one, or dropped when Lichess
 * calls the request itself invalid.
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

  const summary = emptySummary()

  /** Downloads one window and returns how many games Lichess sent. */
  const download = async (options: FetchGamesOptions, onSaved?: (through: number) => Promise<void>) => {
    let batch: StoredGame[] = []
    let received = 0
    let through: number | undefined
    const save = async () => {
      if (batch.length > 0) {
        const { added, duplicates } = await store.addGames(batch)
        summary.added += added
        summary.duplicates += duplicates
        batch = []
        onProgress?.({ ...summary })
      }
      if (through !== undefined) await onSaved?.(through)
    }
    try {
      for await (const raw of fetchLichessGames(name, { ...options, signal, fetchImpl })) {
        received++
        through = raw.createdAt
        const game = toStoredGame(raw, name)
        if (game) batch.push(game)
        else summary.skipped++
        if (batch.length >= BATCH_SIZE) await save()
      }
    } finally {
      await save()
    }
    return received
  }

  let left = max ?? Infinity
  left -= await download(window)
  if (mode !== 'latest') return summary

  const gaps = await store.listImportGaps(name)
  for (const gap of gaps.reverse()) {
    if (left <= 0) {
      summary.gapLeft = 'more'
      break
    }
    try {
      const received = await downloadGap(gap, left)
      if (received >= left) {
        // Lichess stopped at the limit, so there can be more in this gap.
        if ((await store.listImportGaps(name)).length > 0) summary.gapLeft = 'more'
        break
      }
      left -= received
      await store.closeImportGap(gap)
    } catch (error) {
      if (!(error instanceof LichessError)) throw error
      if (error.status === 400) {
        // Asking again would give the same answer.
        await store.closeImportGap(gap)
        continue
      }
      summary.gapLeft = 'failed'
      break
    }
  }
  return summary

  /** Fetches a gap from its oldest game on, and shortens it with every saved batch. */
  function downloadGap(gap: ImportGap, limit: number): Promise<number> {
    const options: FetchGamesOptions = { since: gap.since, until: gap.until, sort: 'dateAsc' }
    if (Number.isFinite(limit)) options.max = limit
    return download(options, async (through) => {
      // An answer outside the gap says nothing about how far it is filled.
      if (through < gap.since || through > gap.until) return
      await store.closeImportGap({ ...gap, until: through })
    })
  }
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
