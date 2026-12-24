import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { DETAILS_SETTING, DETAILS_VERSION, PROGRESS_SETTING } from './analysis/backfill'
import { ANALYSIS_RULES } from './analysis/rules'
import type { FlaggedMove, GameAnalysis, GamePhase, MistakeLabel, Severity } from './analysis/types'
import type { Backup, BackupRecords } from './backup'
import { gameOwner, hasEvals, sameMoves, type Color, type StoredGame } from './game'
import { tidyGaps, withoutSpan, type ImportGap } from './importGaps'
import { mergeStates, stateFromSpan, tidyStates, type ImportState } from './importState'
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

/** See `GameStore.readGameRecords`. */
export interface GameRecords {
  game?: StoredGame
  analysis?: StoredAnalysis
  /** In move order. */
  mistakes: StoredMistake[]
  /** In move order. */
  cards: ReviewCard[]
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

/** The setting that holds the username typed last. */
export const USERNAME_SETTING = 'username'

/** The setting that holds when the last backup was made, in milliseconds since the epoch. */
export const BACKUP_SETTING = 'lastBackup'

/** The setting that holds the import gaps as JSON, see `ImportGap`. */
const GAPS_SETTING = 'importGaps'

/** The setting that holds what the imports have covered as JSON, see `ImportState`. */
const STATES_SETTING = 'importStates'

/** What is stored for one player, see `GameStore.listOwners`. */
export interface GameOwner {
  /** The lowercased name. Null for the uploaded games without a known side. */
  key: string | null
  /** The name as it is shown. Empty when `key` is null. */
  name: string
  games: number
  drills: number
  /** Drills that were answered at least once. */
  practised: number
  /** Games that `GameStore.removeOwner` hands over to the other player, who is stored too. */
  shared: number
}

/** What `GameStore.removeOwner` did. */
export interface RemoveResult {
  /** Games that were deleted. */
  removed: number
  /** Games that now belong to the other player. */
  handedOver: number
}

/** What a restore did, see `GameStore.restore`. */
export interface RestoreResult {
  /** Games that were not on the device before. */
  added: number
  /** Games that were there already. */
  existing: number
  /** Games of `existing` that differ (other moves or the other side), so nothing was taken from the backup. */
  different: number
  /** Drills whose progress came from the backup. */
  progress: number
}

/** What `GameStore.addGames` did with a batch. */
export interface AddResult {
  added: number
  /** See `ImportSummary.duplicates`. */
  duplicates: number
  /** See `ImportSummary.updated`. */
  updated?: number
  /** See `ImportSummary.sidesSet`. */
  sidesSet?: number
  /** See `ImportSummary.sideUnknown`. */
  sideUnknown?: number
}

export interface ImportedRange {
  /** Games stored for the player. Can be 0 when everything seen so far was left out. */
  count: number
  /** Start time of the newest game seen, in milliseconds. */
  newest: number
  /** Start time of the oldest game seen, in milliseconds. */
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
   * is left as it is and counted as a duplicate, with three exceptions:
   *
   * - A copy from the Lichess API replaces a copy of the same game from a PGN
   *   upload, because it carries clocks and computer analysis that the PGN
   *   copy lacks. When the moves and the side of the user are the same, the
   *   analysis, the mistakes and the review cards stay, and the analysis is
   *   marked as due, so that the next one uses what the new copy knows and
   *   `saveAnalysis` tidies up. Otherwise all three are deleted, because they
   *   say nothing about the new copy.
   * - A stored Lichess copy without computer analysis gets the one of a new
   *   copy with the same moves. That happens when the analysis was asked for
   *   on Lichess after the game was imported. Everything made from the game
   *   stays, and its analysis is marked as due. The other way round nothing
   *   changes: a copy with an analysis is never replaced.
   * - A stored game without a known side gets the side of the new copy, when
   *   that one has it. This is how a PGN file that was uploaded without the
   *   user's name is put right by uploading it again. The analysis is marked
   *   as due, because it covers the moves of both players.
   *
   * Games changed by the first two are counted as updated, not as duplicates.
   *
   * The batch is saved as a whole or, on a storage error, not at all.
   */
  async addGames(games: StoredGame[]): Promise<AddResult> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const stored = tx.objectStore('games')
    const analyses = tx.objectStore('analyses')
    const mistakes = tx.objectStore('mistakes')
    const cards = tx.objectStore('cards')
    const markAsDue = async (gameId: string) => {
      const analysis = await analyses.get(gameId)
      if (analysis) await analyses.put(dueAgain(analysis))
    }
    const result: AddResult = { added: 0, duplicates: 0 }
    let updated = 0
    const sidesSet = new Set<string>()
    const sideUnknown = new Set<string>()
    try {
      for (const game of games) {
        const existing = await stored.get(game.id)
        let current = existing ?? game
        if (!existing) {
          await stored.add(game)
          result.added++
        } else {
          let changed = false
          if (existing.source === 'pgn' && game.source === 'lichess') {
            changed = true
            current = game
            await stored.put(game)
            if (existing.userColor === game.userColor && sameMoves(existing.moves, game.moves)) {
              await markAsDue(game.id)
            } else {
              await analyses.delete(game.id)
              for (const key of await mistakes.index('game').getAllKeys(gameRange(game.id))) await mistakes.delete(key)
              for (const key of await cards.index('game').getAllKeys(gameRange(game.id))) await cards.delete(key)
            }
          } else if (gainsEvals(existing, game)) {
            changed = true
            current = withEvals(existing, game)
            await stored.put(current)
            await markAsDue(game.id)
          } else if (!existing.userColor && game.userColor) {
            current = { ...existing, userColor: game.userColor }
            await stored.put(current)
            await markAsDue(game.id)
            sidesSet.add(game.id)
          }
          if (changed) updated++
          else result.duplicates++
        }
        if (game.source === 'pgn' && !current.userColor) sideUnknown.add(game.id)
        else sideUnknown.delete(game.id)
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
    if (updated > 0) result.updated = updated
    if (sidesSet.size > 0) result.sidesSet = sidesSet.size
    if (sideUnknown.size > 0) result.sideUnknown = sideUnknown.size
    return result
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

  /** The time that the imports for a Lichess username have covered. Null before the first one. */
  async importedRange(username: string): Promise<ImportedRange | null> {
    const state = (await this.listImportStates()).find((entry) => entry.user === username.toLowerCase())
    const range = await this.storedRange(username)
    return state ? { count: range?.count ?? 0, oldest: state.from, newest: state.to } : range
  }

  /** The time span of the games stored for a Lichess username. */
  private async storedRange(username: string): Promise<ImportedRange | null> {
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

  private async listImportStates(): Promise<ImportState[]> {
    return parseStates(await this.getSetting(STATES_SETTING))
  }

  /**
   * What the imports for a Lichess username have covered. Null before the
   * first one. For games imported before this was kept, it is worked out from
   * the games themselves.
   */
  async importState(username: string): Promise<ImportState | null> {
    const user = username.toLowerCase()
    const saved = (await this.listImportStates()).find((entry) => entry.user === user)
    if (saved) return saved
    const range = await this.storedRange(user)
    return range && stateFromSpan(user, range)
  }

  /** Remembers what the imports for a player have covered. */
  async saveImportState(state: ImportState): Promise<void> {
    const tx = this.db.transaction('settings', 'readwrite')
    const others = parseStates(await tx.store.get(STATES_SETTING)).filter((entry) => entry.user !== state.user)
    await tx.store.put(JSON.stringify(tidyStates([...others, state])), STATES_SETTING)
    await tx.done
  }

  /**
   * The time between the oldest and the newest game without a Lichess
   * analysis that is stored for a username and began between `since` and
   * `until`. Null when there is no such game.
   */
  async spanWithoutEvals(username: string, since: number, until: number): Promise<{ since: number; until: number } | null> {
    if (since > until) return null
    const user = username.toLowerCase()
    const range = IDBKeyRange.bound([user, since], [user, until])
    let span = null as { since: number; until: number } | null
    let cursor = await this.db.transaction('games').store.index('importedFor').openCursor(range)
    while (cursor) {
      const { playedAt } = cursor.value
      if (!hasEvals(cursor.value)) span = { since: span?.since ?? playedAt, until: playedAt }
      cursor = await cursor.continue()
    }
    return span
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
   * An analysis takes a while, and meanwhile the game can be removed or
   * replaced. With `analysed` given, the stored game is read again in the
   * same transaction, and nothing is saved when it is gone or no longer has
   * the source, side, moves and evaluations that were analysed.
   *
   * @param playedAt Start time of the game, copied onto each mistake so that
   *   mistakes can be listed newest first.
   * @param analysed The game as it was when its analysis began.
   * @returns Whether the analysis was saved.
   */
  async saveAnalysis(
    analysis: StoredAnalysis,
    playedAt: number,
    mistakes: LabelledMistake[],
    analysed?: StoredGame,
  ): Promise<boolean> {
    const gameId = analysis.gameId
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const stored = tx.objectStore('mistakes')
    const cards = tx.objectStore('cards')
    try {
      if (analysed) {
        const now = await tx.objectStore('games').get(gameId)
        if (!now || !sameForAnalysis(now, analysed)) {
          await tx.done
          return false
        }
      }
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
        if (!stillApplies(card.value, oldPlies, newPlies)) await cards.delete(card.primaryKey)
        card = await card.continue()
      }
      await tx.done
      return true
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

  /** Everything the drills of one game are built from, and its cards, all from one moment in time. */
  async readGameRecords(gameId: string): Promise<GameRecords> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards'])
    const [game, analysis, mistakes, cards] = await Promise.all([
      tx.objectStore('games').get(gameId),
      tx.objectStore('analyses').get(gameId),
      tx.objectStore('mistakes').index('game').getAll(gameRange(gameId)),
      tx.objectStore('cards').index('game').getAll(gameRange(gameId)),
    ])
    await tx.done
    return { game, analysis, mistakes, cards }
  }

  /**
   * Brings the cards of one game in step with its drills, in one transaction:
   * all of it or, on a storage error, nothing.
   *
   * `seen` is what the change was worked out from. When the game has another
   * analysis by now, from a restored backup or another tab, nothing is
   * changed and the result is `null`. A card in `remove` stays when it was
   * answered or replaced since. A card in `add` is stored only when there is
   * none with its id, so that no progress is ever overwritten.
   */
  async changeGameCards(
    gameId: string,
    seen: Pick<GameRecords, 'analysis'>,
    remove: readonly ReviewCard[],
    add: readonly ReviewCard[],
  ): Promise<{ created: number; deleted: number } | null> {
    const tx = this.db.transaction(['analyses', 'cards'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const cards = tx.objectStore('cards')
    let created = 0
    let deleted = 0
    try {
      const analysis = await tx.objectStore('analyses').get(gameId)
      if (analysis?.analysedAt !== seen.analysis?.analysedAt || analysis?.rules !== seen.analysis?.rules) return null
      for (const card of remove) {
        const current = await cards.get(card.id)
        if (!current || current.reviews !== card.reviews || current.lastReviewedAt !== card.lastReviewedAt) continue
        await cards.delete(card.id)
        deleted++
      }
      for (const card of add) {
        if ((await cards.getKey(card.id)) !== undefined) continue
        await cards.add(card)
        created++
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
    return { created, deleted }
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

  /**
   * What is stored for each player: the games imported or uploaded for them
   * (see `gameOwner`) and the drills made from those. The player with the
   * most games comes first, the uploads without a known side come last.
   */
  async listOwners(): Promise<GameOwner[]> {
    const tx = this.db.transaction(['games', 'cards', 'settings'])
    const [games, cards, states] = await Promise.all([
      tx.objectStore('games').getAll(),
      tx.objectStore('cards').getAll(),
      tx.objectStore('settings').get(STATES_SETTING),
    ])
    await tx.done
    const spans = importedSpans(games, parseStates(states))
    const owners = new Map<string | null, GameOwner>()
    const ownerOfGame = new Map<string, GameOwner>()
    for (const game of games) {
      const { key, name } = gameOwner(game) ?? { key: null, name: '' }
      let owner = owners.get(key)
      if (!owner) {
        owner = { key, name, games: 0, drills: 0, practised: 0, shared: 0 }
        owners.set(key, owner)
      }
      // The spelling of the player is better than the lowercased key.
      if (owner.name === key) owner.name = name
      owner.games++
      if (heir(game, spans)) owner.shared++
      ownerOfGame.set(game.id, owner)
    }
    for (const card of cards) {
      const owner = ownerOfGame.get(card.gameId)
      if (!owner) continue
      owner.drills++
      if (card.reviews > 0) owner.practised++
    }
    return [...owners.values()].sort((a, b) => Number(a.key === null) - Number(b.key === null) || b.games - a.games)
  }

  /**
   * Deletes all games of one player with their analyses, mistakes and review
   * cards, in one transaction: everything or, on a storage error, nothing.
   * The saved username is cleared when it is the name of that player, and
   * what the imports for that player have covered is forgotten.
   *
   * One kind of game stays: a Lichess game against another player whose games
   * are stored too, when it lies in the time that player's imports cover (see
   * `heir`). Each game is stored once, for the player imported first, so this
   * is the only copy, and no later import would fetch it again. It is handed
   * over: it becomes a game of the other player. Its analysis, mistakes and
   * cards are deleted all the same, because they are about the wrong side,
   * and it waits to be analysed.
   *
   * It is safe at any time. An analysis under way for a deleted game is not
   * saved (see `saveAnalysis`), and an answer to a drill whose card is gone
   * is not stored.
   *
   * @param key The `key` from `listOwners`. Null deletes the uploaded games
   *   without a known side.
   */
  async removeOwner(key: string | null): Promise<RemoveResult> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards', 'settings'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const settings = tx.objectStore('settings')
    const result: RemoveResult = { removed: 0, handedOver: 0 }
    try {
      const games = await tx.objectStore('games').getAll()
      const states = parseStates(await settings.get(STATES_SETTING))
      const spans = importedSpans(games, states)
      for (const game of games) {
        if ((gameOwner(game)?.key ?? null) !== key) continue
        const next = heir(game, spans)
        if (next) {
          await tx.objectStore('games').put({ ...game, importedFor: next.key, userColor: next.side })
          result.handedOver++
        } else {
          await tx.objectStore('games').delete(game.id)
          result.removed++
        }
        await tx.objectStore('analyses').delete(game.id)
        for (const name of ['mistakes', 'cards'] as const) {
          const records = tx.objectStore(name)
          for (const record of await records.index('game').getAllKeys(gameRange(game.id))) await records.delete(record)
        }
      }
      if (key !== null) {
        const username = await settings.get(USERNAME_SETTING)
        if (username?.trim().toLowerCase() === key) await settings.delete(USERNAME_SETTING)
        if (states.some((state) => state.user === key)) {
          await settings.put(JSON.stringify(states.filter((state) => state.user !== key)), STATES_SETTING)
        }
        const gaps = parseGaps(await settings.get(GAPS_SETTING))
        if (gaps.length > 0) await settings.put(JSON.stringify(gaps.filter((gap) => gap.user !== key)), GAPS_SETTING)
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
    return result
  }

  /** The spans of time that the next import for a Lichess username has to fill. */
  async listImportGaps(username: string): Promise<ImportGap[]> {
    const user = username.toLowerCase()
    return parseGaps(await this.getSetting(GAPS_SETTING)).filter((gap) => gap.user === user)
  }

  /** Notes that the games of a span were downloaded, or cannot be: it is no longer part of any gap. */
  async closeImportGap(span: ImportGap): Promise<void> {
    const tx = this.db.transaction('settings', 'readwrite')
    const left = withoutSpan(parseGaps(await tx.store.get(GAPS_SETTING)), span)
    if (left.length > 0) await tx.store.put(JSON.stringify(left), GAPS_SETTING)
    else await tx.store.delete(GAPS_SETTING)
    await tx.done
  }

  /** Everything that goes into a backup, all from one moment in time. */
  async readBackupRecords(): Promise<BackupRecords> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards', 'settings'])
    const settings = tx.objectStore('settings')
    const [games, analyses, mistakes, cards, username, detailsVersion, gaps, states] = await Promise.all([
      tx.objectStore('games').getAll(),
      tx.objectStore('analyses').getAll(),
      tx.objectStore('mistakes').getAll(),
      tx.objectStore('cards').getAll(),
      settings.get(USERNAME_SETTING),
      settings.get(DETAILS_SETTING),
      settings.get(GAPS_SETTING),
      settings.get(STATES_SETTING),
    ])
    await tx.done
    return {
      games,
      analyses,
      mistakes,
      cards,
      settings: { username, detailsVersion, importGaps: parseGaps(gaps), importStates: parseStates(states) },
    }
  }

  /**
   * Merges a backup into what is stored, in one transaction: as a whole or,
   * on any error, not at all. The backup must come from `parseBackup`, which
   * has checked every record. The rules:
   *
   * - Nothing is taken away. Every stored game stays, and so does every
   *   stored card that was ever answered, with at least the progress it has.
   * - A game that is not stored yet is added with everything that belongs to
   *   it.
   * - A game on both sides with other moves, or for which the user's side is
   *   known on both and differs, stays exactly as it is on the device.
   * - Any other game on both sides is the same game. The stored copy stays,
   *   except that a Lichess copy replaces a PGN copy, a Lichess analysis is
   *   added to a copy without one, and a known side fills in an unknown one,
   *   as in `addGames`.
   * - Its analysis, with the mistakes, stays as well. The one from the
   *   backup is used when the device has none that is usable (none at all, a
   *   failed one, or one made without knowing the side). It is also used when
   *   the stored one is due to be redone and the one from the backup is up
   *   to date, unless an answered card would then lose its move.
   * - For a card on both sides the one with more reviews is kept, then the
   *   one reviewed later, then the stored one. A card from the backup
   *   is left out when the analysis that is kept says something else about its
   *   move (the rule of `saveAnalysis`).
   * - A kept analysis is marked as due when the copy of the game changed, and
   *   one from the backup when it was made from another copy than the kept one.
   * - The username is taken only when none is saved. The time of the last
   *   backup is taken only when the device had no games.
   * - Import gaps are kept from both sides, and a new one is noted when the
   *   imports for a player on the two sides do not overlap in time. What
   *   they covered is joined (see `mergeStates`).
   *
   * When the mistake labels in the backup were not made with the current
   * rules, all stored mistakes are marked to be labelled again, which
   * `backfillMistakeDetails` then does.
   */
  async restore(backup: Backup): Promise<RestoreResult> {
    const tx = this.db.transaction(['games', 'analyses', 'mistakes', 'cards', 'settings'], 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    const games = tx.objectStore('games')
    const analyses = tx.objectStore('analyses')
    const mistakes = tx.objectStore('mistakes')
    const cards = tx.objectStore('cards')
    const settings = tx.objectStore('settings')
    const result: RestoreResult = { added: 0, existing: 0, different: 0, progress: 0 }
    let labelsTaken = false

    try {
      const wasEmpty = (await games.count()) === 0
      const gaps = [...parseGaps(await settings.get(GAPS_SETTING)), ...(backup.settings.importGaps ?? [])]
      const states = new Map(parseStates(await settings.get(STATES_SETTING)).map((state) => [state.user, state]))
      const theirStates = backup.settings.importStates ?? []
      const theirSpans = importedSpans(
        backup.games.map((entry) => entry.game),
        theirStates,
      )
      for (const [user, theirs] of theirSpans) {
        const theirState = theirStates.find((state) => state.user === user)
        const span = IDBKeyRange.bound([user, -Infinity], [user, Infinity])
        const oldest = await games.index('importedFor').openKeyCursor(span, 'next')
        const newest = await games.index('importedFor').openKeyCursor(span, 'prev')
        const myState =
          states.get(user) ??
          (oldest && newest ? stateFromSpan(user, { oldest: oldest.key[1], newest: newest.key[1] }) : undefined)
        if (!myState) {
          if (theirState) states.set(user, theirState)
          continue
        }
        states.set(user, mergeStates(myState, theirState ?? stateFromSpan(user, theirs)))
        const mine = { oldest: myState.from, newest: myState.to }
        const [first, second] = mine.oldest <= theirs.oldest ? [mine, theirs] : [theirs, mine]
        if (first.newest + 1 < second.oldest) gaps.push({ user, since: first.newest + 1, until: second.oldest - 1 })
      }
      const tidied = tidyGaps(gaps)
      if (tidied.length > 0) await settings.put(JSON.stringify(tidied), GAPS_SETTING)
      if (states.size > 0) await settings.put(JSON.stringify(tidyStates([...states.values()])), STATES_SETTING)

      for (const theirs of backup.games) {
        const id = theirs.game.id
        const stored = await games.get(id)
        const side = stored?.userColor ?? theirs.game.userColor
        if (stored) {
          result.existing++
          const otherSide = theirs.game.userColor !== undefined && theirs.game.userColor !== side
          if (otherSide || !sameMoves(stored.moves, theirs.game.moves)) {
            result.different++
            continue
          }
        } else {
          result.added++
        }

        const takeCopy = !stored || (stored.source === 'pgn' && theirs.game.source === 'lichess')
        const takeEvals = !takeCopy && gainsEvals(stored, theirs.game)
        const game: StoredGame = takeCopy ? { ...theirs.game } : takeEvals ? withEvals(stored, theirs.game) : { ...stored }
        if (side) game.userColor = side
        const copyChanged = !stored || takeCopy || takeEvals || stored.userColor !== side
        if (copyChanged) await games.put(game)

        const oldAnalysis = await analyses.get(id)
        const oldMistakes = await mistakes.index('game').getAll(gameRange(id))
        const oldCards = await cards.index('game').getAll(gameRange(id))
        const oldPlies = new Set(oldMistakes.map((mistake) => mistake.ply))
        const theirPlies = new Set(theirs.mistakes.map((mistake) => mistake.ply))
        const sameSide = theirs.game.userColor === side
        const oldUsable = oldAnalysis !== undefined && oldAnalysis.error === undefined && stored?.userColor === side
        const theirsUsable = theirs.analysis !== undefined && theirs.analysis.error === undefined && sameSide
        const theirsIsNewer =
          theirsUsable &&
          theirs.analysis?.rules === ANALYSIS_RULES &&
          oldAnalysis?.rules !== ANALYSIS_RULES &&
          !oldCards.some((card) => card.reviews > 0 && !stillApplies(card, oldPlies, theirPlies))

        let plies = oldPlies
        if (theirs.analysis && (theirsUsable ? !oldUsable || theirsIsNewer : sameSide && !oldAnalysis)) {
          plies = theirPlies
          labelsTaken ||= theirs.mistakes.length > 0
          for (const mistake of oldMistakes) await mistakes.delete(mistake.id)
          for (const mistake of theirs.mistakes) await mistakes.put({ ...mistake, playedAt: game.playedAt })
          const sameCopy = game.source === theirs.game.source && hasEvals(game) === hasEvals(theirs.game)
          await analyses.put(sameCopy ? theirs.analysis : dueAgain(theirs.analysis))
        } else if (oldAnalysis && copyChanged) {
          await analyses.put(dueAgain(oldAnalysis))
        }

        if (!sameSide) continue
        const known = new Map(oldCards.map((card) => [card.id, card]))
        for (const card of theirs.cards) {
          if (stored && !stillApplies(card, theirPlies, plies)) continue
          if (!hasMoreProgress(card, known.get(card.id))) continue
          await cards.put(card)
          if (card.reviews > 0) result.progress++
        }
      }

      const { username, detailsVersion } = backup.settings
      if (username && !(await settings.get(USERNAME_SETTING))) await settings.put(username, USERNAME_SETTING)
      if (wasEmpty) await settings.put(String(backup.exportedAt), BACKUP_SETTING)
      if (detailsVersion === DETAILS_VERSION) {
        if (wasEmpty) await settings.put(detailsVersion, DETAILS_SETTING)
      } else if (labelsTaken) {
        await settings.delete(DETAILS_SETTING)
        await settings.delete(PROGRESS_SETTING)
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
    return result
  }
}

/** The `game` index keys of one game's mistakes or cards. */
function gameRange(gameId: string): IDBKeyRange {
  return IDBKeyRange.bound([gameId, -Infinity], [gameId, Infinity])
}

/** The analysis without its `rules`, so that the game is due to be analysed again. */
function dueAgain(analysis: StoredAnalysis): StoredAnalysis {
  const { rules: _rules, ...rest } = analysis
  return rest
}

/** Whether a stored Lichess copy of a game lacks the computer analysis that a new copy of it has. */
function gainsEvals(stored: StoredGame, copy: StoredGame): boolean {
  return (
    stored.source === 'lichess' &&
    copy.source === 'lichess' &&
    !hasEvals(stored) &&
    hasEvals(copy) &&
    sameMoves(stored.moves, copy.moves)
  )
}

/** The stored copy with the computer analysis of the new one. Everything else on it stays. */
function withEvals(stored: StoredGame, copy: StoredGame): StoredGame {
  const game: StoredGame = { ...stored, evals: copy.evals }
  if (!game.division && copy.division) game.division = copy.division
  return game
}

/** Whether an analysis of one copy of a game holds for the other copy. */
function sameForAnalysis(a: StoredGame, b: StoredGame): boolean {
  return (
    a.source === b.source &&
    a.userColor === b.userColor &&
    a.moves === b.moves &&
    JSON.stringify(a.evals) === JSON.stringify(b.evals)
  )
}

/**
 * Whether a card still fits after the flagged moves of its game changed, by
 * the rule described at `GameStore.saveAnalysis`.
 */
function stillApplies(card: ReviewCard, before: ReadonlySet<number>, after: ReadonlySet<number>): boolean {
  const was = before.has(card.ply)
  const is = after.has(card.ply)
  return (was && is) || (card.kind === 'safe-or-blunder' && !was && !is)
}

/** Whether a card from a backup replaces the stored one: more reviews, then the later review. */
function hasMoreProgress(card: ReviewCard, stored: ReviewCard | undefined): boolean {
  if (!stored) return true
  if (card.reviews !== stored.reviews) return card.reviews > stored.reviews
  return (card.lastReviewedAt ?? 0) > (stored.lastReviewedAt ?? 0)
}

function parseGaps(saved: string | undefined): ImportGap[] {
  try {
    const gaps = JSON.parse(saved ?? '[]') as unknown
    return Array.isArray(gaps) ? tidyGaps(gaps) : []
  } catch {
    return []
  }
}

function parseStates(saved: string | undefined): ImportState[] {
  try {
    const states = JSON.parse(saved ?? '[]') as unknown
    return Array.isArray(states) ? tidyStates(states) : []
  } catch {
    return []
  }
}

interface Span {
  oldest: number
  newest: number
}

/**
 * The other player of a Lichess game when that player's own games are stored
 * too and the game lies in the time they cover, so that no import would ask
 * for it again. When the games of `game.importedFor` are removed, such a game
 * is handed over instead. A game outside that time is not: it would stretch
 * the time that counts as covered, and the games in between would be missed.
 */
function heir(game: StoredGame, spans: ReadonlyMap<string, Span>): { key: string; side: Color; name: string } | null {
  if (game.importedFor === undefined) return null
  for (const side of ['white', 'black'] as const) {
    const { name } = game[side]
    const key = name.toLowerCase()
    const span = key === game.importedFor ? undefined : spans.get(key)
    if (span && span.oldest <= game.playedAt && game.playedAt <= span.newest) return { key, side, name }
  }
  return null
}

/**
 * The time that the imports for each Lichess username have covered: what was
 * remembered about it, otherwise from the oldest to the newest stored game.
 */
function importedSpans(games: StoredGame[], states: readonly ImportState[]): Map<string, Span> {
  const spans = new Map<string, Span>()
  for (const game of games) {
    if (game.importedFor === undefined) continue
    const span = spans.get(game.importedFor)
    if (!span) {
      spans.set(game.importedFor, { oldest: game.playedAt, newest: game.playedAt })
    } else {
      span.oldest = Math.min(span.oldest, game.playedAt)
      span.newest = Math.max(span.newest, game.playedAt)
    }
  }
  for (const { user, from, to } of states) spans.set(user, { oldest: from, newest: to })
  return spans
}
