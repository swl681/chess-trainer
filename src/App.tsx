import { useCallback, useEffect, useRef, useState } from 'react'
import { AnalysisPanel } from './components/AnalysisPanel'
import { GameList, SHOWN } from './components/GameList'
import { ImportPanel } from './components/ImportPanel'
import { MISTAKES_SHOWN, MistakeList } from './components/MistakeList'
import { backfillMistakeDetails } from './lib/analysis/backfill'
import type { Classifier } from './lib/analysis/mistakeDetails'
import type { Engine } from './lib/analysis/types'
import { classifyMistake } from './lib/classify'
import { createStockfishEngine } from './lib/engine/stockfishEngine'
import type { StoredGame } from './lib/game'
import { isValidUsername } from './lib/lichess'
import {
  GameStore,
  type ImportedRange,
  type MistakePatterns,
  type SeverityCounts,
  type StoredMistake,
} from './lib/store'

/** Everything the screen shows that comes from storage. */
interface Stored {
  games: StoredGame[]
  total: number
  analysed: number
  failed: number
  mistakes: StoredMistake[]
  counts: SeverityCounts
  patterns: MistakePatterns
}

const NOTHING_STORED: Stored = {
  games: [],
  total: 0,
  analysed: 0,
  failed: 0,
  mistakes: [],
  counts: { blunder: 0, mistake: 0, inaccuracy: 0 },
  patterns: { labels: {}, unlabelled: 0, phases: { opening: 0, middlegame: 0, endgame: 0 } },
}

async function load(db: GameStore): Promise<Stored> {
  const [games, total, analysed, failed, mistakes, counts, patterns] = await Promise.all([
    db.listGames(SHOWN),
    db.countGames(),
    db.countAnalysedGames(),
    db.countFailedAnalyses(),
    db.listMistakes(MISTAKES_SHOWN),
    db.countMistakesBySeverity(),
    db.mistakePatterns(),
  ])
  return { games, total, analysed, failed, mistakes, counts, patterns }
}

const startStockfish = () => createStockfishEngine()

interface Props {
  /** Starts the engine used for analysis. Stockfish in a Web Worker by default. */
  createEngine?: () => Promise<Engine>
  /** Labels each flagged move. The app's own classifier by default. */
  classify?: Classifier
}

function App({ createEngine = startStockfish, classify = classifyMistake }: Props) {
  const [store, setStore] = useState<GameStore | null>(null)
  const [storeError, setStoreError] = useState(false)
  const [blocked, setBlocked] = useState(false)
  /** Number of the newest load from storage. Results of older loads are dropped. */
  const latestLoad = useRef(0)
  const [stored, setStored] = useState<Stored>(NOTHING_STORED)
  const { games, total } = stored
  const [username, setUsername] = useState('')
  const [range, setRange] = useState<ImportedRange | null>(null)

  useEffect(() => {
    let cancelled = false
    let opened: GameStore | null = null
    GameStore.open(undefined, {
      onBlocked: () => {
        if (!cancelled) setBlocked(true)
      },
    })
      .then(async (db) => {
        opened = db
        const request = ++latestLoad.current
        const [saved, found] = await Promise.all([db.getSetting('username'), load(db)])
        if (cancelled) return db.close()
        setBlocked(false)
        setUsername(saved ?? '')
        if (request === latestLoad.current) setStored(found)
        setStore(db)
      })
      .catch(() => {
        if (!cancelled) {
          setBlocked(false)
          setStoreError(true)
        }
      })
    return () => {
      cancelled = true
      opened?.close()
    }
  }, [])

  const refresh = useCallback(() => {
    if (!store) return
    // Refreshes can overlap (an import ending while the analysis reports a
    // finished game). Only the newest one may update the screen.
    const request = ++latestLoad.current
    load(store)
      .then((found) => {
        if (request === latestLoad.current) setStored(found)
      })
      .catch(() => setStoreError(true))
  }, [store])

  // Mistakes stored by an earlier version of the app have no labels and no
  // game phase. They are worked out once, here, without the engine.
  useEffect(() => {
    if (!store) return
    backfillMistakeDetails(store, classify)
      .then((rewritten) => {
        if (rewritten > 0) refresh()
      })
      .catch(() => {
        // Nothing is lost: the next visit tries again.
      })
  }, [store, classify, refresh])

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
      {blocked && !store && (
        <p role="alert" className="error">
          This app is open in another tab that uses an older version. Close the other tabs of this app to continue.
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
          <AnalysisPanel
            store={store}
            total={total}
            analysed={stored.analysed}
            failed={stored.failed}
            createEngine={createEngine}
            classify={classify}
            onChange={refresh}
          />
          <MistakeList
            mistakes={stored.mistakes}
            counts={stored.counts}
            patterns={stored.patterns}
            analysed={stored.analysed}
          />
          <GameList games={games} total={total} />
        </>
      )}
    </main>
  )
}

export default App
