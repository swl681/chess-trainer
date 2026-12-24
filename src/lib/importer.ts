import { emptySummary, type ImportSummary, type StoredGame } from './game'
import type { ImportGap } from './importGaps'
import { joinOngoing, type ImportState, type OngoingGame } from './importState'
import {
  EARLIEST_GAME,
  fetchLichessGames,
  fetchLichessGamesById,
  isOngoing,
  isStandard,
  LichessError,
  MAX_IDS,
  toStoredGame,
  type FetchGamesOptions,
} from './lichess'
import { gameFromPgn, splitPgn } from './pgnFile'
import type { GameStore } from './store'

/** Games are saved, and progress is reported, after every so many received. */
const BATCH_SIZE = 50

/**
 * When going back in time, how many games more than asked for one import looks
 * through to find usable ones. At the 20 to 25 games a second that Lichess
 * sends, this is about a minute and a half.
 */
export const MAX_EXTRA_LOOKED = 2000

/** The most games asked for at once to replace a few that could not be used. */
const MAX_REFILL = 300

/**
 * How far before the newest game seen an import looks for games that got a
 * Lichess analysis since. People ask for one soon after the game, and a month
 * still catches the games of someone who imports every few weeks.
 */
export const ANALYSIS_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000

/** The most analysed games an import looks at again, the newest first: 10 seconds at the speed of Lichess. */
export const ANALYSIS_LOOKBACK_MAX = 200

/**
 * How much earlier than needed a request with a filter (`analysed` or
 * `perfType`) starts. Lichess answers those from its search, where the time
 * of a game is not exactly its start: seen on the real server, games close to
 * the edges of the window were left out, and `until` left out games that
 * began before it.
 */
const FILTER_MARGIN_MS = 24 * 60 * 60 * 1000

export interface LichessImportOptions {
  store: GameStore
  username: string
  /**
   * `latest` fetches games newer than the ones already seen, or the most
   * recent games on a first import. `older` fetches games from before the
   * oldest one seen. `analysis` fetches no new games: it looks for a Lichess
   * analysis of all stored games that have none.
   */
  mode: 'latest' | 'older' | 'analysis'
  /**
   * How many games to add on a first import or when loading older games.
   * Catching up fetches all new games. What they leave of this number is
   * used for the gaps, see `ImportGap`.
   */
  max?: number
  signal?: AbortSignal
  onProgress?: (summary: ImportSummary) => void
  fetchImpl?: typeof fetch
}

/**
 * Imports a user's games from Lichess into the store, one request at a time.
 * Games are saved in batches, so an interrupted import keeps what it has
 * downloaded so far, and what was covered is saved with every batch (see
 * `ImportState`), so the next import goes on from there.
 *
 * Every import first asks which games are still being played. They are
 * remembered, so that they are fetched by id once they are over, however long
 * that takes and however many newer games are stored by then. That holds for
 * those from before the time covered too, which stays as it is.
 *
 * Going back in time, variants and games that are stored already do not count
 * towards `max`. The import goes on until it has added that many, has reached
 * the first game of the player or has looked through `MAX_EXTRA_LOOKED` more.
 *
 * After the new games, a `latest` import sees to what is left to do in the
 * time already covered: games that ended since, gaps left by a restored
 * backup (the newest first), correspondence games missed by earlier versions
 * of the app, and games of the last month that got a Lichess analysis since.
 * A failure there never fails the import: it is reported in `gapLeft`, and the
 * next import tries again.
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
  const user = name.toLowerCase()
  const summary = emptySummary()
  let state = await store.importState(name)

  if (mode === 'analysis') {
    await refreshAnalysis(-Infinity, Infinity)
    return summary
  }

  const startedAt = Date.now()
  const playing: OngoingGame[] = []
  for await (const game of fetchLichessGames(name, { only: 'ongoing', signal, fetchImpl })) {
    if (isOngoing(game) && isStandard(game)) playing.push({ id: game.id, createdAt: game.createdAt })
  }
  if (playing.length > 0) summary.ongoing = playing.length
  /** Everything to fetch once it is over. What began after the time covered is found by the next import. */
  let unfinished = joinOngoing(state?.ongoing ?? [], playing)

  if (!state || mode === 'older') {
    await goBack(max ?? Infinity)
    return summary
  }

  const { from, to: before } = state
  await cover({ from, to: before })
  // Oldest first, so that a download that stops part way leaves no gap.
  const received = await download({ since: before + 1, sort: 'dateAsc' }, (_, last) =>
    cover({ from, to: Math.max(before, settled(last)) }),
  )

  try {
    await fetchEnded()
    await fillGaps((max ?? Infinity) - received)
    await recheck()
    await refreshAnalysis(before - ANALYSIS_LOOKBACK_MS, before, ANALYSIS_LOOKBACK_MAX)
  } catch (error) {
    if (!(error instanceof LichessError)) throw error
    summary.gapLeft = 'failed'
  }
  return summary

  /**
   * How far the time is covered when a game that began at `time` was seen. A
   * game that began during this import can have been passed over while it was
   * played, without being in the list of ongoing games. So the time after the
   * start of the import counts as open, unless the clock here is behind.
   */
  function settled(time: number): number {
    return time > startedAt && time <= Date.now() ? startedAt : time
  }

  /** Saves a change of what is covered, with the unfinished games to remember. */
  async function cover(change: Partial<ImportState> & Pick<ImportState, 'from' | 'to'>): Promise<void> {
    if (change.from > change.to) return
    const ongoing = unfinished.filter((game) => game.createdAt <= change.to)
    state = { ...state, user, ...change, ongoing }
    await store.saveImportState(state)
  }

  /** Saves a batch. Games known to be stored already are only counted when `quiet` is not set. */
  async function save(batch: StoredGame[], quiet: boolean): Promise<void> {
    if (batch.length === 0) return
    const { added, duplicates, updated } = await store.addGames(batch)
    summary.added += added
    if (!quiet) summary.duplicates += duplicates
    if (updated) summary.updated = (summary.updated ?? 0) + updated
  }

  /**
   * Downloads one window and returns how many games Lichess sent for it.
   * With a filter, a wider window is asked for (see `FILTER_MARGIN_MS`), and
   * the games outside the one given are left out here.
   *
   * @param onSaved Called after each saved batch with the start of the first
   *   and the last game received so far.
   * @param quiet Do not count games that are stored already or left out.
   */
  async function download(
    options: FetchGamesOptions,
    onSaved?: (first: number, last: number) => Promise<void>,
    quiet = false,
  ): Promise<number> {
    const { since = -Infinity, until = Infinity } = options
    if (until < EARLIEST_GAME) return 0
    const asked = { ...options, signal, fetchImpl }
    if (options.analysed !== undefined || options.perfType !== undefined) {
      asked.since = since - FILTER_MARGIN_MS
      asked.until = undefined
    }
    let batch: StoredGame[] = []
    let count = 0
    let unsaved = 0
    let first: number | undefined
    let last: number | undefined
    const flush = async () => {
      await save(batch, quiet)
      batch = []
      unsaved = 0
      if (first !== undefined && last !== undefined) await onSaved?.(first, last)
      onProgress?.({ ...summary })
    }
    try {
      for await (const raw of fetchLichessGames(name, asked)) {
        // An answer outside the window says nothing about how far it is done.
        if (raw.createdAt < since || raw.createdAt > until) continue
        count++
        unsaved++
        first ??= raw.createdAt
        last = raw.createdAt
        if (isOngoing(raw)) continue
        const game = toStoredGame(raw, name)
        if (game) batch.push(game)
        else if (!quiet) summary.skipped++
        if (unsaved >= BATCH_SIZE) await flush()
      }
    } finally {
      if (unsaved > 0) await flush()
    }
    return count
  }

  /** Goes back in time from the oldest game seen until `wanted` games were added. */
  async function goBack(wanted: number): Promise<void> {
    const mostLooked = wanted + MAX_EXTRA_LOOKED
    let until = state ? state.from - 1 : undefined
    let looked = 0
    let useless = 0
    for (;;) {
      const gained = summary.added + (summary.updated ?? 0)
      if (gained >= wanted || looked >= mostLooked) {
        summary.older = 'more'
        return
      }
      const options: FetchGamesOptions = { until }
      if (Number.isFinite(wanted)) {
        // The first request asks for just the games wanted. Those that
        // replace the ones left out ask for at least 30 at a time, and for
        // more after pages without any use.
        const refill = looked === 0 ? 0 : Math.min(MAX_REFILL, 30 * 2 ** useless)
        options.max = Math.min(Math.max(wanted - gained, refill), mostLooked - looked)
      }
      const received = await download(options, async (first, last) => {
        until = last - 1
        await cover({ from: last, to: state?.to ?? settled(first) })
      })
      // Only an empty answer is taken as the end, not a short one. There is
      // none before the time when Lichess began, so that is not asked for.
      if (received === 0) {
        summary.older = 'start'
        return
      }
      looked += received
      useless = summary.added + (summary.updated ?? 0) > gained ? 0 : useless + 1
    }
  }

  /** Fetches the remembered games that are no longer being played. */
  async function fetchEnded(): Promise<void> {
    const still = new Set(playing.map((game) => game.id))
    const ended = (state?.ongoing ?? []).filter((game) => !still.has(game.id)).map((game) => game.id)
    for (let start = 0; start < ended.length; start += MAX_IDS) {
      const ids = ended.slice(start, start + MAX_IDS)
      const batch: StoredGame[] = []
      const missing = new Set(ids)
      const done = new Set<string>()
      for await (const raw of fetchLichessGamesById(ids, { signal, fetchImpl })) {
        missing.delete(raw.id)
        if (isOngoing(raw)) continue
        done.add(raw.id)
        if (raw.status === 'aborted' || raw.status === 'noStart') continue
        const game = toStoredGame(raw, name)
        if (game) batch.push(game)
        else summary.skipped++
      }
      await save(batch, true)
      // A game that Lichess leaves out was most likely aborted and deleted. An
      // answer can also be cut short, so it is asked for once more.
      unfinished = unfinished
        .filter((game) => !done.has(game.id) && !(missing.has(game.id) && game.missed))
        .map((game) => (missing.has(game.id) ? { ...game, missed: true } : game))
      if (state) await cover({ from: state.from, to: state.to })
      onProgress?.({ ...summary })
    }
  }

  /** Works on the gaps, the newest first, until `left` games were received. */
  async function fillGaps(left: number): Promise<void> {
    const gaps = await store.listImportGaps(name)
    for (const gap of gaps.reverse()) {
      if (left <= 0) {
        summary.gapLeft = 'more'
        return
      }
      try {
        const received = await downloadGap(gap, left)
        if (received >= left) {
          // Lichess stopped at the limit, so there can be more in this gap.
          if ((await store.listImportGaps(name)).length > 0) summary.gapLeft = 'more'
          return
        }
        left -= received
      } catch (error) {
        // Asking again for what Lichess calls invalid would give the same answer.
        if (!isInvalidRequest(error)) throw error
      }
      await store.closeImportGap(gap)
    }
  }

  /** Fetches a gap from its oldest game on, and shortens it with every saved batch. */
  function downloadGap(gap: ImportGap, limit: number): Promise<number> {
    const options: FetchGamesOptions = { since: gap.since, until: gap.until, sort: 'dateAsc' }
    if (Number.isFinite(limit)) options.max = limit
    return download(options, (_, last) => store.closeImportGap({ ...gap, until: last }))
  }

  /**
   * Looks for the correspondence games that earlier versions of the app
   * missed. It is done once, in one go: what the filtered answer has covered
   * is only certain at its end.
   */
  async function recheck(): Promise<void> {
    if (state?.recheckFrom === undefined) return
    const { from, to, recheckFrom } = state
    try {
      await download({ since: recheckFrom, perfType: 'correspondence' }, undefined, true)
    } catch (error) {
      if (!isInvalidRequest(error)) throw error
    }
    await cover({ from, to, recheckFrom: undefined })
  }

  /** Fetches the games of a time again that Lichess has analysed, when some are stored without that. */
  async function refreshAnalysis(since: number, until: number, limit?: number): Promise<void> {
    const span = await store.spanWithoutEvals(name, since, until)
    if (!span) return
    const options: FetchGamesOptions = { ...span, analysed: true }
    if (limit !== undefined) options.max = limit
    await download(options, undefined, true)
  }
}

function isInvalidRequest(error: unknown): boolean {
  return error instanceof LichessError && error.status === 400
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
