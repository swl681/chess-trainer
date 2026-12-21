import { useCallback, useEffect, useState } from 'react'
import { GameList } from './components/GameList'
import { ImportPanel } from './components/ImportPanel'
import type { StoredGame } from './lib/game'
import { isValidUsername } from './lib/lichess'
import { GameStore, type ImportedRange } from './lib/store'

function App() {
  const [store, setStore] = useState<GameStore | null>(null)
  const [storeError, setStoreError] = useState(false)
  const [games, setGames] = useState<StoredGame[]>([])
  const [username, setUsername] = useState('')
  const [range, setRange] = useState<ImportedRange | null>(null)

  useEffect(() => {
    let cancelled = false
    let opened: GameStore | null = null
    GameStore.open()
      .then(async (db) => {
        opened = db
        const [saved, stored] = await Promise.all([db.getSetting('username'), db.listGames()])
        if (cancelled) return db.close()
        setUsername(saved ?? '')
        setGames(stored)
        setStore(db)
      })
      .catch(() => {
        if (!cancelled) setStoreError(true)
      })
    return () => {
      cancelled = true
      opened?.close()
    }
  }, [])

  const refresh = useCallback(() => {
    if (store) void store.listGames().then(setGames)
  }, [store])

  // The span of games already imported for the typed username decides whether
  // the import fetches only new games.
  useEffect(() => {
    if (!store) return
    let cancelled = false
    const name = username.trim()
    const lookup = isValidUsername(name) ? store.importedRange(name) : Promise.resolve(null)
    void lookup.then((found) => {
      if (!cancelled) setRange(found)
    })
    return () => {
      cancelled = true
    }
  }, [store, username, games])

  return (
    <main>
      <h1>Chess Trainer</h1>
      <p>Import your games, find your mistakes, and train on them.</p>
      {storeError && (
        <p role="alert" className="error">
          This browser would not open local storage, so games cannot be saved. Private browsing mode can cause this.
        </p>
      )}
      {store && (
        <>
          <ImportPanel
            store={store}
            username={username}
            onUsernameChange={setUsername}
            range={range}
            onChange={refresh}
          />
          <GameList games={games} />
        </>
      )}
    </main>
  )
}

export default App
