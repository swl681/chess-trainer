import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { StoredGame } from './game'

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

  static async open(name = 'chess-trainer'): Promise<GameStore> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(database) {
        const games = database.createObjectStore('games', { keyPath: 'id' })
        games.createIndex('playedAt', 'playedAt')
        games.createIndex('importedFor', ['importedFor', 'playedAt'])
        database.createObjectStore('settings')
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
   *
   * The batch is saved as a whole or, on a storage error, not at all.
   */
  async addGames(games: StoredGame[]): Promise<{ added: number; duplicates: number }> {
    const tx = this.db.transaction('games', 'readwrite')
    // The rejection is reported through the awaits below.
    tx.done.catch(() => {})
    let added = 0
    let duplicates = 0
    const seen = new Set<string>()
    try {
      for (const game of games) {
        const existing = seen.has(game.id) ? game : await tx.store.get(game.id)
        if (!existing) {
          await tx.store.add(game)
          added++
        } else {
          if (existing.source === 'pgn' && game.source === 'lichess') await tx.store.put(game)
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
}
