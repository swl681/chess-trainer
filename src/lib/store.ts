import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { StoredGame } from './game'

interface Schema extends DBSchema {
  games: {
    key: string
    value: StoredGame
    indexes: { playedAt: number }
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
        database.createObjectStore('settings')
      },
    })
    return new GameStore(db)
  }

  close(): void {
    this.db.close()
  }

  /** Stores the games that are not stored yet. Existing games are left as they are. */
  async addGames(games: StoredGame[]): Promise<{ added: number; duplicates: number }> {
    const tx = this.db.transaction('games', 'readwrite')
    let added = 0
    let duplicates = 0
    const seen = new Set<string>()
    for (const game of games) {
      if (seen.has(game.id) || (await tx.store.getKey(game.id)) !== undefined) {
        duplicates++
      } else {
        seen.add(game.id)
        await tx.store.add(game)
        added++
      }
    }
    await tx.done
    return { added, duplicates }
  }

  /** All stored games, newest first. */
  async listGames(): Promise<StoredGame[]> {
    const games = await this.db.getAllFromIndex('games', 'playedAt')
    return games.reverse()
  }

  countGames(): Promise<number> {
    return this.db.count('games')
  }

  /** The time span of the games already imported for a Lichess username. */
  async importedRange(username: string): Promise<ImportedRange | null> {
    const user = username.toLowerCase()
    let range: ImportedRange | null = null
    let cursor = await this.db.transaction('games').store.openCursor()
    while (cursor) {
      const game = cursor.value
      if (game.importedFor === user) {
        range = range
          ? {
              count: range.count + 1,
              newest: Math.max(range.newest, game.playedAt),
              oldest: Math.min(range.oldest, game.playedAt),
            }
          : { count: 1, newest: game.playedAt, oldest: game.playedAt }
      }
      cursor = await cursor.continue()
    }
    return range
  }

  getSetting(key: string): Promise<string | undefined> {
    return this.db.get('settings', key)
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.put('settings', value, key)
  }
}
