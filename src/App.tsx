import { useCallback, useEffect, useState } from 'react'
import { GameList, SHOWN } from './components/GameList'
import { ImportPanel } from './components/ImportPanel'
import type { StoredGame } from './lib/game'
import { isValidUsername } from './lib/lichess'
import { GameStore, type ImportedRange } from './lib/store'

function App() {
  const [store, setStore] = useState<GameStore | null>(null)
  const [storeError, setStoreError] = useState(false)
  const [games, setGames] = useState<StoredGame[]>([])
  const [total, setTotal] = useState(0)
  const [username, setUsername] = useState('')
  const [range, setRange] = useState<ImportedRange | null>(null)

  useEffect(() => {
    let cancelled = false
    let opened: GameStore | null = null
    GameStore.open()
      .then(async (db) => {
        opened = db
        const [saved, stored, count] = await Promise.all([
          db.getSetting('username'),
          db.listGames(SHOWN),
          db.countGames(),
        ])
        if (cancelled) return db.close()
        setUsername(saved ?? '')
        setGames(stored)
        setTotal(count)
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
    if (!store) return
    Promise.all([store.listGames(SHOWN), store.countGames()])
      .then(([stored, count]) => {
        setGames(stored)
        setTotal(count)
      })
      .catch(() => setStoreError(true))
  }, [store])

  // The span of games already imported for the typed username decides whether
  // the import fetches only new games.
  useEffect(() => {
    if (!store) return
    let cancelled = false
    const name = username.trim()
    const lookup = isValidUsername(name) ? store.importedRange(name) : Promise.resolve(null)
    lookup
      .then((found) => {
        if (!cancelled) setRange(found)
      })
      .catch(() => {
        if (!cancelled) setRange(null)
      })
    return () => {
      cancelled = true
    }
  }, [store, username, total])

  return (
    <main>
      <h1>Chess Trainer</h1>
      <p>Import your games, find your mistakes, and train on them.</p>
      {storeError && (
        <p role="alert" className="error">
          This browser's local storage is not working, so games cannot be saved or shown. Private browsing mode can
          cause this.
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
          <GameList games={games} total={total} />
        </>
      )}
    </main>
  )
}

export default App
