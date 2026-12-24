import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { ANALYSIS_RULES } from './analysis/rules'
import type { FlaggedMove, GameAnalysis, GamePhase, MistakeLabel, Severity } from './analysis/types'
import type { StoredGame } from './game'
import type { ReviewCard } from './training/types'

/**
 * The stored analysis of one game. A game that could not be analysed (its
 * moves cannot be replayed, or the engine failed on it twice) is stored with
 * `error` set and no evaluations, so that it counts as dealt with and is not
 * tried again until `ANALYSIS_RULES` changes.
 */
export interface StoredAnalysis extends GameAnalysis {
  /** Why the game could not be analysed. Absent for a normal analysis. */
  error?: string
  /**
   * The `ANALYSIS_RULES` the analysis was made with, set by `saveAnalysis`.
   * Absent on analyses made before this was recorded and on those marked as
   * out of date. Anything but the current number means that the game is due
   * to be analysed again. Until then its analysis, mistakes and review cards
   * stay in use.
   */
  rules?: number
}

/** A flagged move together with what was worked out about it. */
export interface LabelledMistake extends FlaggedMove {
  /** What kind of mistake it was. Empty when no rule matched or it was never classified. */
  labels: MistakeLabel[]
  /** The phase of the game. Absent on records made before phases were stored. */
  phase?: GamePhase
  /** The mover's clock after the move, in seconds. Absent when the game has no clocks. */
  clockSeconds?: number
}

/** One flagged move of one game, as kept in the browser. */
export interface StoredMistake extends LabelledMistake {
  /** `${gameId}:${ply}` */
  id: string
  gameId: string
  /** Start time of the game, in milliseconds since the epoch. 0 when unknown. */
  playedAt: number
}

/** The parts of a stored mistake that are worked out without the engine. */
export type MistakeDetailFields = Pick<LabelledMistake, 'labels' | 'phase' | 'clockSeconds'>

export type SeverityCounts = Record<Severity, number>

/** See `GameStore.listKeys`. */
export interface StoredKeys {
  games: string[]
  analysed: string[]
  failed: string[]
  mistakes: string[]
  cards: string[]
  /**
   * When the analysis of a game was made, in milliseconds since the epoch,
   * by game id. Holds only the games analysed with the current rules.
   */
  analysedAt: Map<string, number>
}

/** See `GameStore.readStatsRecords`. */
export interface StatsRecords {
  games: StoredGame[]
  /** One entry per stored analysis: the game it belongs to and whether it failed. */
  analyses: { gameId: string; failed: boolean }[]
  mistakes: StoredMistake[]
  cards: ReviewCard[]
}

interface Schema extends DBSchema {
  games: {
    key: string
    value: StoredGame
    indexes: {
      playedAt: number
      /** Games imported for a Lichess username, in time order. */
      importedFor: [string, number]
    }
  }
  settings: {
    key: string
    value: string
  }
  analyses: {
    key: string
    value: StoredAnalysis
    indexes: {
      /** Only the analyses that failed: records without `error` are not indexed. */
      error: string
      /**
       * `[rules, analysedAt]`. Analyses without `rules` are not indexed, so a
       * key cursor over the current number walks exactly the analyses that
       * are up to date, with the time each was made, without reading them.
       */
      rules: [number, number]
    }
  }
  mistakes: {
    key: string
    value: StoredMistake
    indexes: {
      /** The mistakes of one game, in move order. */
      game: [string, number]
      /** All mistakes in time order: game start, then game, then move. */
      newest: [number, string, number]
      severity: string
    }
  }
  cards: {
    key: string
    value: ReviewCard
    indexes: {
      /** All cards in the order in which they are due. */
      due: number
      /** The cards of one game, in move order. */
      game: [string, number]
    }
  }
}

/**
 * Database version. Version 1 has `games` and `settings`. Version 2 adds
 * `analyses` and `mistakes`. Version 3 adds `cards`. Version 4 adds the
 * `rules` index on `analyses`.
 */
const DB_VERSION = 4

/** The part of the `rules` index that holds the analyses made with the current rules. */
function currentRules(): IDBKeyRange {
  return IDBKeyRange.bound([ANALYSIS_RULES, -Infinity], [ANALYSIS_RULES, Infinity])
}

export interface ImportedRange {
  count: number
  /** Start time of the newest stored game, in milliseconds. */
  newest: number
  /** Start time of the oldest stored game, in milliseconds. */
  oldest: number
}

/** Game storage in the browser's IndexedDB. Nothing leaves the device. */
export class GameStore {
  private readonly db: IDBPDatabase<Schema>

  private constructor(db: IDBPDatabase<Schema>) {
    this.db = db
  }

  /**
   * Opens the database, creating or upgrading it when needed.
   *
   * An upgrade has to wait while another tab still has the old version open.
   * `onBlocked` is called when that happens, so the screen can ask the user to
   * close the other tabs. The promise stays pending and resolves normally once
   * they are closed.
   */
  static async open(name = 'chess-trainer', options: { onBlocked?: () => void } = {}): Promise<GameStore> {
    const db = await openDB<Schema>(name, DB_VERSION, {
      blocked() {
        options.onBlocked?.()
      },
      upgrade(database, oldVersion, _newVersion, tx) {
        if (oldVersion < 1) {
          const games = database.createObjectStore('games', { keyPath: 'id' })
          games.createIndex('playedAt', 'playedAt')
          games.createIndex('importedFor', ['importedFor', 'playedAt'])
          database.createObjectStore('settings')
        }
        if (oldVersion < 2) {
          const analyses = database.createObjectStore('analyses', { keyPath: 'gameId' })
          analyses.createIndex('error', 'error')
          const mistakes = database.createObjectStore('mistakes', { keyPath: 'id' })
          mistakes.createIndex('game', ['gameId', 'ply'])
          mistakes.createIndex('newest', ['playedAt', 'gameId', 'ply'])
          mistakes.createIndex('severity', 'severity')
        }
        if (oldVersion < 3) {
          const cards = database.createObjectStore('cards', { keyPath: 'id' })
          cards.createIndex('due', 'dueAt')
          cards.createIndex('game', ['gameId', 'ply'])
        }
        if (oldVersion < 4) {
          tx.objectStore('analyses').createIndex('rules', ['rules', 'analysedAt'])
        }
      },
      // A newer version of the app in another tab wants to upgrade the
      // database. Let it, instead of blocking it for as long as this tab lives.
      blocking() {
        db.close()
      },
    })
    return new GameStore(db)
  }

  close(): void {
    this.db.close()
  }

  /**
   * Stores the games that are not stored yet. A game that is already stored
   * is left as it is and counted as a duplicate, with one exception: a copy
   * from the Lichess API replaces a copy of the same game from a PGN upload,
   * because it carries clocks and computer analysis that the PGN copy lacks.
   * The analysis, the mistakes and the review cards of the replaced copy are
   * deleted with it, so the game is analysed again with what the new copy
   * knows: the user's colour and the Lichess evaluations.
   *
   * The batch is saved as a whole or, on a storage error, not at all.
   */
  async addGames(games: StoredGame[]): Promise<{ added: number; duplicates: number }> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const stored = tx.objectStore('games')
    const mistakes = tx.objectStore('mistakes')
    const cards = tx.objectStore('cards')
    let added = 0
    let duplicates = 0
    const seen = new Set<string>()
    try {
      for (const game of games) {
        const existing = seen.has(game.id) ? game : await stored.get(game.id)
        if (!existing) {
          await stored.add(game)
          added++
        } else {
          if (existing.source === 'pgn' && game.source === 'lichess') {
            await stored.put(game)
            await tx.objectStore('analyses').delete(game.id)
            for (const key of await mistakes.index('game').getAllKeys(gameRange(game.id))) await mistakes.delete(key)
            for (const key of await cards.index('game').getAllKeys(gameRange(game.id))) await cards.delete(key)
          }
          duplicates++
        }
        seen.add(game.id)
      }
      await tx.done
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction has already ended.
      }
      throw error
    }
    return { added, duplicates }
  }

  /** Stored games, newest first. */
  async listGames(limit?: number): Promise<StoredGame[]> {
    const games: StoredGame[] = []
    let cursor = await this.db.transaction('games').store.index('playedAt').openCursor(null, 'prev')
    while (cursor && (limit === undefined || games.length < limit)) {
      games.push(cursor.value)
      cursor = await cursor.continue()
    }
    return games
  }

  /**
   * The start time of every stored game by game id, 0 when unknown. Read
   * from the index alone, without the games themselves.
   */
  async listGameDates(): Promise<Map<string, number>> {
    const dates = new Map<string, number>()
    let cursor = await this.db.transaction('games').store.index('playedAt').openKeyCursor()
    while (cursor) {
      dates.set(cursor.primaryKey, cursor.key)
      cursor = await cursor.continue()
    }
    return dates
  }

  countGames(): Promise<number> {
    return this.db.count('games')
  }

  /** The time span of the games already imported for a Lichess username. */
  async importedRange(username: string): Promise<ImportedRange | null> {
    const user = username.toLowerCase()
    const span = IDBKeyRange.bound([user, -Infinity], [user, Infinity])
    const index = this.db.transaction('games').store.index('importedFor')
    const [count, first, last] = await Promise.all([
      index.count(span),
      index.openKeyCursor(span, 'next'),
      index.openKeyCursor(span, 'prev'),
    ])
    if (!first || !last) return null
    return { count, oldest: first.key[1], newest: last.key[1] }
  }

  getSetting(key: string): Promise<string | undefined> {
    return this.db.get('settings', key)
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.put('settings', value, key)
  }

  /**
   * Stores the analysis of a game together with its flagged moves, replacing
   * any earlier analysis and all earlier mistakes of that game. Everything is
   * saved in one transaction: as a whole or, on a storage error, not at all.
   *
   * The review cards of the game are tidied up in the same transaction,
   * because the drills are built from the mistakes. A card keeps its progress
   * when nothing changed for its move, which is one of two cases:
   *
   * - the move was a mistake before and still is one, or
   * - the card is a `safe-or-blunder` card, the only kind that can sit on a
   *   move that is not a mistake, and the move was a mistake neither before
   *   nor now.
   *
   * Every other card of the game is deleted: its move stopped being a
   * mistake or became one, so what the card recorded no longer applies. The
   * same rule holds for an analysis saved with an error and for a game that
   * had no analysis before. With no earlier mistakes, only the second case
   * can keep a card.
   *
   * @param playedAt Start time of the game, copied onto each mistake so that
   *   mistakes can be listed newest first.
   */
  async saveAnalysis(analysis: StoredAnalysis, playedAt: number, mistakes: LabelledMistake[]): Promise<void> {
    const gameId = analysis.gameId
    const tx = this.db.transaction(['analyses', 'mistakes', 'cards'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const stored = tx.objectStore('mistakes')
    const cards = tx.objectStore('cards')
    try {
      const oldPlies = new Set<number>()
      let old = await stored.index('game').openKeyCursor(gameRange(gameId))
      while (old) {
        oldPlies.add(old.key[1])
        await stored.delete(old.primaryKey)
        old = await old.continue()
      }
      await tx.objectStore('analyses').put({ ...analysis, rules: ANALYSIS_RULES })
      const newPlies = new Set<number>()
      for (const mistake of mistakes) {
        await stored.put({ ...mistake, id: `${gameId}:${mistake.ply}`, gameId, playedAt })
        newPlies.add(mistake.ply)
      }
      let card = await cards.index('game').openCursor(gameRange(gameId))
      while (card) {
        const { ply, kind } = card.value
        const was = oldPlies.has(ply)
        const is = newPlies.has(ply)
        const unchanged = (was && is) || (kind === 'safe-or-blunder' && !was && !is)
        if (!unchanged) await cards.delete(card.primaryKey)
        card = await card.continue()
      }
      await tx.done
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction has already ended.
      }
      throw error
    }
  }

  getAnalysis(gameId: string): Promise<StoredAnalysis | undefined> {
    return this.db.get('analyses', gameId)
  }

  /** Games that have been analysed, including those that could not be read. */
  countAnalysedGames(): Promise<number> {
    return this.db.count('analyses')
  }

  /** Analysed games that are due to be analysed again: see `StoredAnalysis.rules`. */
  async countOutdatedAnalyses(): Promise<number> {
    const store = this.db.transaction('analyses').store
    const [all, current] = await Promise.all([store.count(), store.index('rules').count(currentRules())])
    return all - current
  }

  /** Games whose analysis was given up: see `StoredAnalysis.error`. */
  countFailedAnalyses(): Promise<number> {
    return this.db.countFromIndex('analyses', 'error')
  }

  /**
   * Stored games that have no analysis made with the current rules: first
   * those never analysed, then those due to be analysed again, each newest
   * first.
   */
  async listUnanalysedGames(limit?: number): Promise<StoredGame[]> {
    const tx = this.db.transaction(['games', 'analyses'])
    const analyses = tx.objectStore('analyses')
    const [current, any] = await Promise.all([analyses.index('rules').getAllKeys(currentRules()), analyses.getAllKeys()])
    const upToDate = new Set(current)
    const analysed = new Set(any)
    const games = tx.objectStore('games')
    // Only keys are walked, so analysed games are never read from disk.
    const fresh: string[] = []
    const outdated: string[] = []
    let cursor = await games.index('playedAt').openKeyCursor(null, 'prev')
    while (cursor && (limit === undefined || fresh.length < limit)) {
      const id = cursor.primaryKey
      if (!analysed.has(id)) fresh.push(id)
      else if (!upToDate.has(id)) outdated.push(id)
      cursor = await cursor.continue()
    }
    const ids = [...fresh, ...outdated].slice(0, limit)
    const found = await Promise.all(ids.map((id) => games.get(id)))
    return found.filter((game) => game !== undefined)
  }

  /** The flagged moves of one game, in move order. */
  listGameMistakes(gameId: string): Promise<StoredMistake[]> {
    return this.db.getAllFromIndex('mistakes', 'game', gameRange(gameId))
  }

  /**
   * Flagged moves of all games, newest game first. Within a game the later
   * moves come first.
   */
  async listMistakes(limit?: number): Promise<StoredMistake[]> {
    const mistakes: StoredMistake[] = []
    let cursor = await this.db.transaction('mistakes').store.index('newest').openCursor(null, 'prev')
    while (cursor && (limit === undefined || mistakes.length < limit)) {
      mistakes.push(cursor.value)
      cursor = await cursor.continue()
    }
    return mistakes
  }

  /** How many flagged moves are stored, by severity. */
  async countMistakesBySeverity(): Promise<SeverityCounts> {
    const index = this.db.transaction('mistakes').store.index('severity')
    const [inaccuracy, mistake, blunder] = await Promise.all([
      index.count('inaccuracy'),
      index.count('mistake'),
      index.count('blunder'),
    ])
    return { inaccuracy, mistake, blunder }
  }

  getGame(id: string): Promise<StoredGame | undefined> {
    return this.db.get('games', id)
  }

  /**
   * Stored mistakes in the order of their ids, for going through all of them
   * in batches.
   *
   * @param after Continue after this mistake id. Start at the beginning when absent.
   */
  listMistakesAfter(after: string | undefined, limit: number): Promise<StoredMistake[]> {
    const range = after === undefined ? null : IDBKeyRange.lowerBound(after, true)
    return this.db.getAll('mistakes', range, limit)
  }

  /**
   * Replaces the labels, phase and clock of stored mistakes, in one
   * transaction. Everything else on each record is kept.
   *
   * `expected` is the record the new details were worked out from. When the
   * stored record is no longer exactly that one (the game was analysed again
   * in the meantime, or the mistake is gone), the update is skipped, so
   * details of an older move never land on a newer record.
   *
   * Returns the number of records rewritten.
   */
  async saveMistakeDetails(updates: { expected: StoredMistake; details: MistakeDetailFields }[]): Promise<number> {
    const tx = this.db.transaction('mistakes', 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    let rewritten = 0
    try {
      for (const { expected, details } of updates) {
        const current = await tx.store.get(expected.id)
        if (!current || JSON.stringify(current) !== JSON.stringify(expected)) continue
        // Start from the record without the old values, so that a clock that
        // no longer applies does not stay behind.
        const { labels: _labels, phase: _phase, clockSeconds: _clock, ...rest } = current
        await tx.store.put({ ...rest, ...details })
        rewritten++
      }
      await tx.done
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction has already ended.
      }
      throw error
    }
    return rewritten
  }

  async deleteSetting(key: string): Promise<void> {
    await this.db.delete('settings', key)
  }

  /**
   * Stores review cards, replacing those already stored under the same id.
   * The batch is saved as a whole or, on a storage error, not at all.
   *
   * A card whose `ply` or `dueAt` is not a finite number is refused, and
   * then nothing of the batch is stored: such a card would be missing from
   * the indexes, so it could never be listed as due or deleted with its game.
   */
  async putCards(cards: ReviewCard[]): Promise<void> {
    for (const card of cards) {
      if (!Number.isFinite(card.ply) || !Number.isFinite(card.dueAt)) {
        throw new TypeError(`Card ${card.id} has a ply or a due time that is not a finite number`)
      }
    }
    const tx = this.db.transaction('cards', 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    try {
      for (const card of cards) await tx.store.put(card)
      await tx.done
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction has already ended.
      }
      throw error
    }
  }

  getCard(id: string): Promise<ReviewCard | undefined> {
    return this.db.get('cards', id)
  }

  /**
   * All cards due at `now` or earlier, the longest overdue first. Cards due
   * at the same moment come in the order of their ids.
   *
   * There is no limit on purpose. A session is picked from the full list
   * (see `planSession`): a card that was never practised is due since it was
   * created, so in this order the unpractised cards come before most of the
   * practised ones, and a shortened list could hold no practised card at all.
   *
   * @param now Milliseconds since the epoch.
   */
  listDueCards(now: number): Promise<ReviewCard[]> {
    return this.db.getAllFromIndex('cards', 'due', IDBKeyRange.upperBound(now))
  }

  /** All review cards, in the order of their ids. */
  listCards(): Promise<ReviewCard[]> {
    return this.db.getAll('cards')
  }

  countCards(): Promise<number> {
    return this.db.count('cards')
  }

  /**
   * Deletes the review cards of one game: all of them or, on a storage
   * error, none. Returns how many were deleted.
   */
  async deleteCardsForGame(gameId: string): Promise<number> {
    const tx = this.db.transaction('cards', 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    try {
      const keys = await tx.store.index('game').getAllKeys(gameRange(gameId))
      for (const key of keys) await tx.store.delete(key)
      await tx.done
      return keys.length
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction has already ended.
      }
      throw error
    }
  }

  /**
   * The keys of everything that drills are built from, read without the
   * records themselves, so that this stays cheap with thousands of games:
   * the ids of the stored games, of the games with an analysis, of those
   * whose analysis failed, of the mistakes (`${gameId}:${ply}`) and of the
   * review cards (`${kind}:${gameId}:${ply}`), and when each up-to-date
   * analysis was made. All from one moment in time.
   */
  async listKeys(): Promise<StoredKeys> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards'])
    const [games, analysed, failed, mistakes, cards] = await Promise.all([
      tx.objectStore('games').getAllKeys(),
      tx.objectStore('analyses').getAllKeys(),
      tx.objectStore('analyses').index('error').getAllKeys(),
      tx.objectStore('mistakes').getAllKeys(),
      tx.objectStore('cards').getAllKeys(),
    ])
    const analysedAt = new Map<string, number>()
    let cursor = await tx.objectStore('analyses').index('rules').openKeyCursor(currentRules())
    while (cursor) {
      analysedAt.set(cursor.primaryKey, cursor.key[1])
      cursor = await cursor.continue()
    }
    await tx.done
    return { games, analysed, failed, mistakes, cards, analysedAt }
  }

  /**
   * Everything the statistics are worked out from, all from one moment in
   * time. The analyses are read as keys only (which games have one, and
   * which of those failed), because a stored analysis holds every
   * evaluation of its game and the statistics need none of them.
   */
  async readStatsRecords(): Promise<StatsRecords> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards'])
    const [games, analysed, failed, mistakes, cards] = await Promise.all([
      tx.objectStore('games').getAll(),
      tx.objectStore('analyses').getAllKeys(),
      tx.objectStore('analyses').index('error').getAllKeys(),
      tx.objectStore('mistakes').getAll(),
      tx.objectStore('cards').getAll(),
    ])
    await tx.done
    const failedIds = new Set(failed)
    return {
      games,
      analyses: analysed.map((gameId) => ({ gameId, failed: failedIds.has(gameId) })),
      mistakes,
      cards,
    }
  }

  /**
   * Deletes review cards by id: all of them or, on a storage error, none.
   * An id without a card is skipped. Used to clear cards whose drill can no
   * longer be built, without touching the other cards of the game.
   */
  async deleteCards(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return
    const tx = this.db.transaction('cards', 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    try {
      for (const id of ids) await tx.store.delete(id)
      await tx.done
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction has already ended.
      }
      throw error
    }
  }
}

/** The `game` index keys of one game's mistakes or cards. */
function gameRange(gameId: string): IDBKeyRange {
  return IDBKeyRange.bound([gameId, -Infinity], [gameId, Infinity])
}
