import { useCallback, useEffect, useRef, useState } from 'react'
import { AnalysisPanel } from './components/AnalysisPanel'
import { ProgressView } from './components/dashboard/ProgressView'
import { DataPanel } from './components/DataPanel'
import { GameList, SHOWN } from './components/GameList'
import { ImportPanel } from './components/ImportPanel'
import { InstallHint } from './components/InstallHint'
import { MISTAKES_SHOWN, MistakeList } from './components/MistakeList'
import { TrainView, type SyncState } from './components/train/TrainView'
import { UpdateNotice } from './components/UpdateNotice'
import { ViewTabs } from './components/ViewTabs'
import { backfillMistakeDetails, mistakeDetailsPending } from './lib/analysis/backfill'
import type { Classifier } from './lib/analysis/mistakeDetails'
import type { EngineFactory } from './lib/analysis/types'
import { classifyMistake } from './lib/classify'
import { createStockfishEngine } from './lib/engine/stockfishEngine'
import type { Backup } from './lib/backup'
import type { StoredGame } from './lib/game'
import { keepData } from './lib/keepData'
import { isValidUsername } from './lib/lichess'
import {
  GameStore,
  USERNAME_SETTING,
  type ImportedRange,
  type SeverityCounts,
  type StoredMistake,
} from './lib/store'
import { syncCards } from './lib/training/cardSync'
import { isDue } from './lib/training/scheduler'
import { viewFromHash, type View } from './lib/view'

/** Everything the screen shows that comes from storage. */
interface Stored {
  games: StoredGame[]
  total: number
  analysed: number
  failed: number
  /** Analysed games that are due to be analysed again. */
  outdated: number
  mistakes: StoredMistake[]
  counts: SeverityCounts
}

const NOTHING_STORED: Stored = {
  games: [],
  total: 0,
  analysed: 0,
  failed: 0,
  outdated: 0,
  mistakes: [],
  counts: { blunder: 0, mistake: 0, inaccuracy: 0 },
}

async function load(db: GameStore): Promise<Stored> {
  const [games, total, analysed, failed, outdated, mistakes, counts] = await Promise.all([
    db.listGames(SHOWN),
    db.countGames(),
    db.countAnalysedGames(),
    db.countFailedAnalyses(),
    db.countOutdatedAnalyses(),
    db.listMistakes(MISTAKES_SHOWN),
    db.countMistakesBySeverity(),
  ])
  return { games, total, analysed, failed, outdated, mistakes, counts }
}

/** While old mistakes are brought up to date, the screen is refreshed at most this often. */
const BACKFILL_REFRESH_MS = 1000

/** While an analysis runs and there are drills already, new ones are looked for at most this often. */
const RUNNING_SYNC_MS = 15_000

/** The heading that takes the focus when a view is opened. */
const VIEW_HEADING: Record<View, string> = {
  games: 'import-heading',
  train: 'train-heading',
  progress: 'progress-heading',
}

const startStockfish: EngineFactory = (options) => createStockfishEngine(options)

interface Props {
  /** Starts the engine used for analysis. Stockfish in a Web Worker by default. */
  createEngine?: EngineFactory
  /** Labels each flagged move. The app's own classifier by default. */
  classify?: Classifier
  /** How long a new drill ignores answers, in milliseconds. Default 400. Tests set 0. */
  answerGuardMs?: number
  /** The least time between two refreshes of the Progress screen, in milliseconds. Tests set 0. */
  progressRefreshMs?: number
}

function App({ createEngine = startStockfish, classify = classifyMistake, answerGuardMs, progressRefreshMs }: Props) {
  const [store, setStore] = useState<GameStore | null>(null)
  const [storeError, setStoreError] = useState(false)
  const [blocked, setBlocked] = useState(false)
  /** Number of the newest load from storage. Results of older loads are dropped. */
  const latestLoad = useRef(0)
  /** Whether stored mistakes are still waiting for their types and phases. */
  const [typesPending, setTypesPending] = useState(false)
  const wasPending = useRef(false)
  /** Counts up when a restored backup brought mistakes that need their types worked out. */
  const [backfills, setBackfills] = useState(0)
  /** The last run that works out mistake types. Never rejects. */
  const backfillRun = useRef<Promise<void>>(Promise.resolve())
  const [importing, setImporting] = useState(false)
  /** Counts up when games were added, changed or removed. */
  const [gameChanges, setGameChanges] = useState(0)
  // The newest classifier, without restarting work when a parent passes a new function.
  const classifier = useRef(classify)
  useEffect(() => {
    classifier.current = classify
  }, [classify])
  const [stored, setStored] = useState<Stored>(NOTHING_STORED)
  /** Counts the refreshes from storage: each one means that the stored data may have changed. */
  const [refreshes, setRefreshes] = useState(0)
  const { games, total } = stored
  const [username, setUsername] = useState('')
  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash))
  /** `wanted`: an analysis has ended and the drills of its last games are still being made. */
  const [sync, setSync] = useState<SyncState & { wanted: boolean }>({
    running: false,
    result: null,
    version: 0,
    failed: false,
    wanted: false,
  })
  /** How far a running analysis is, for the Train screen. Null when none runs. */
  const [analysing, setAnalysing] = useState<{ done: number; total: number } | null>(null)
  const reportAnalysing = useCallback((progress: { done: number; total: number } | null) => {
    setAnalysing((old) => {
      const same = old && progress ? old.done === progress.done && old.total === progress.total : old === progress
      return same ? old : progress
    })
  }, [])
  /** How many drills could be practised now. */
  const [ready, setReady] = useState(0)
  const drillsReady = useRef(0)
  /** Counts up when a session is asked for from another screen. */
  const [startRequest, setStartRequest] = useState(0)
  /** Whether a drill session is open on the Train screen. */
  const [inSession, setInSession] = useState(false)
  // While the user is at a drill, nothing else should keep the page busy.
  const syncPaused = inSession && view === 'train'

  // After a switch of views the focus goes to the heading of the new one.
  const moveFocus = useRef(false)
  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    document.getElementById(VIEW_HEADING[view])?.focus()
  }, [view])

  // The view is kept in the address, so a reload or the back button finds it again.
  useEffect(() => {
    const onHashChange = () => {
      moveFocus.current = true
      setView(viewFromHash(window.location.hash))
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  const showView = useCallback((next: View) => {
    moveFocus.current = true
    setView(next)
    if (viewFromHash(window.location.hash) !== next) window.location.hash = next
  }, [])
  const startTraining = useCallback(() => {
    setStartRequest((count) => count + 1)
    showView('train')
  }, [showView])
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
        const [saved, found, pending] = await Promise.all([
          db.getSetting(USERNAME_SETTING),
          load(db),
          mistakeDetailsPending(db),
        ])
        if (cancelled) return db.close()
        setBlocked(false)
        wasPending.current = pending
        setTypesPending(pending)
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

  /** Reads everything again from storage. Resolves when the screen has the result. */
  const refresh = useCallback(async () => {
    if (!store) return
    // Refreshes can overlap (an import ending while the analysis reports a
    // finished game). Only the newest one may update the screen.
    const request = ++latestLoad.current
    setRefreshes((count) => count + 1)
    try {
      const found = await load(store)
      if (request === latestLoad.current) setStored(found)
    } catch {
      setStoreError(true)
    }
  }, [store])

  // Review cards follow the drills that the stored games give. The work runs
  // in the background, and runs asked for while one is under way are joined
  // into one that follows it (see `syncCards`).
  const syncStop = useRef<AbortController | null>(null)
  const syncsRunning = useRef(0)
  /** A sync was asked for, or cut short, while it was paused. */
  const syncWaiting = useRef(false)
  const paused = useRef(syncPaused)
  const syncNow = useCallback(() => {
    if (!store) return
    if (paused.current) {
      syncWaiting.current = true
      return
    }
    const controller = syncStop.current ?? new AbortController()
    syncStop.current = controller
    syncsRunning.current++
    const onStart = () => {
      if (!controller.signal.aborted) setSync((state) => ({ ...state, running: true }))
    }
    const finished = (result: SyncState['result'], failed: boolean) => {
      syncsRunning.current--
      const running = syncsRunning.current > 0
      if (controller.signal.aborted) {
        setSync((state) => ({ ...state, running }))
        return
      }
      setSync((state) => ({
        ...state,
        running,
        result: result?.completed ? result : state.result,
        version: state.version + 1,
        failed,
      }))
    }
    syncCards(store, { signal: controller.signal, onStart }).then(
      (result) => finished(result, false),
      () => finished(null, true),
    )
  }, [store])
  useEffect(
    () => () => {
      syncStop.current?.abort()
      syncStop.current = null
    },
    [store],
  )
  // A session stops a sync that is under way. It goes on when the session
  // ends or the user leaves the Train screen.
  useEffect(() => {
    paused.current = syncPaused
    if (syncPaused) {
      if (syncsRunning.current > 0) syncWaiting.current = true
      syncStop.current?.abort()
      syncStop.current = null
    } else if (syncWaiting.current) {
      syncWaiting.current = false
      syncNow()
    }
  }, [syncPaused, syncNow])
  useEffect(() => {
    if (view === 'train') syncNow()
  }, [view, syncNow])

  useEffect(() => {
    if (!store) return
    let cancelled = false
    store
      .listCards()
      .then((cards) => {
        if (cancelled) return
        const now = Date.now()
        const count = cards.filter((card) => isDue(card, now)).length
        drillsReady.current = count
        setReady(count)
      })
      .catch(() => {
        // The Train screen says so when the drills cannot be read.
      })
      .finally(() => {
        // A sync that began before the last game was finished does not count.
        if (cancelled || syncsRunning.current > 0) return
        setSync((state) => (state.wanted ? { ...state, wanted: false } : state))
      })
    return () => {
      cancelled = true
    }
  }, [store, sync.version, inSession])

  // Training can begin while the analysis goes on: games that are finished
  // give their drills at once until there are some, and now and then after that.
  const lastRunningSync = useRef(0)
  const gamesDone = analysing?.done ?? 0
  useEffect(() => {
    if (gamesDone === 0) return
    if (drillsReady.current > 0 && Date.now() - lastRunningSync.current < RUNNING_SYNC_MS) return
    lastRunningSync.current = Date.now()
    syncNow()
  }, [gamesDone, syncNow])

  const analysisEnded = useCallback(() => {
    // Until that run has ended the drills of the last games are still missing.
    setSync((state) => ({ ...state, wanted: true }))
    syncNow()
  }, [syncNow])

  // Mistakes stored by an earlier version of the app have no labels and no
  // game phase. They are worked out once, here, without the engine. Leaving
  // the screen stops the work, and the next visit continues it.
  useEffect(() => {
    if (!store) return
    const controller = new AbortController()
    let refreshed = Date.now()
    backfillRun.current = backfillMistakeDetails(store, {
      classify: (flagged) => classifier.current(flagged),
      signal: controller.signal,
      onProgress: () => {
        if (controller.signal.aborted || Date.now() - refreshed < BACKFILL_REFRESH_MS) return
        refreshed = Date.now()
        void refresh()
      },
    })
      .then(async (result) => {
        if (controller.signal.aborted || !result.completed) return
        // The summary appears only once the screen has the finished data.
        // Another tab may have done the work, so this one read old data.
        if (result.rewritten > 0 || wasPending.current) await refresh()
        wasPending.current = false
        if (controller.signal.aborted) return
        setTypesPending(false)
        // New labels can change which drills a game gives.
        if (result.rewritten > 0) syncNow()
      })
      .catch(() => {
        // Nothing is lost: the next visit continues.
      })
    return () => controller.abort()
  }, [store, refresh, syncNow, backfills])

  // The browser is asked to keep the data once there is some worth keeping:
  // after an import and after a training session.
  const wasInSession = useRef(false)
  useEffect(() => {
    if (store && wasInSession.current && !inSession) void keepData(store)
    wasInSession.current = inSession
  }, [store, inSession])

  const importEnded = useCallback(() => {
    setGameChanges((count) => count + 1)
    if (store) void keepData(store)
    return refresh()
  }, [store, refresh])

  /** Merges a backup into the stored data and brings the screen and the drills up to date. */
  const restore = useCallback(
    async (backup: Backup) => {
      if (!store) throw new Error('The storage is not open')
      // A card sync under way could write a new card over a restored one, so
      // it is stopped, and this waits until it has ended.
      syncStop.current?.abort()
      syncStop.current = null
      await syncCards(store, { signal: AbortSignal.abort() })
      // The check of the mistake types when the app opens must not end after
      // the restore, or it would call the restored mistakes checked too.
      await backfillRun.current
      try {
        const result = await store.restore(backup)
        const [saved, pending] = await Promise.all([store.getSetting(USERNAME_SETTING), mistakeDetailsPending(store)])
        setUsername((typed) => typed || (saved ?? ''))
        wasPending.current = pending
        setTypesPending(pending)
        if (pending) setBackfills((count) => count + 1)
        void keepData(store)
        return result
      } finally {
        setGameChanges((count) => count + 1)
        await refresh()
        syncNow()
      }
    },
    [store, refresh, syncNow],
  )

  const removeGames = useCallback(
    async (key: string | null) => {
      if (!store) return { removed: 0, handedOver: 0 }
      try {
        const removed = await store.removeOwner(key)
        setUsername((typed) => (typed.trim().toLowerCase() === key ? '' : typed))
        return removed
      } finally {
        setGameChanges((count) => count + 1)
        await refresh()
        // Clears cards that a sync under way made for a game that is gone.
        syncNow()
      }
    },
    [store, refresh, syncNow],
  )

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
  }, [store, username, total, gameChanges])

  return (
    <main className={syncPaused ? 'training' : undefined}>
      <header className="top">
        <h1>Chess Trainer</h1>
        <ViewTabs view={view} onChange={showView} />
      </header>
      <UpdateNotice hidden={inSession} importing={importing} analysing={analysing !== null} />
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
      {/* All screens stay in place and one is shown: the analysis keeps
          running while training, and a session is still there after a look
          at the games. */}
      {store && (
        <div hidden={view !== 'train'}>
          <TrainView
            store={store}
            active={view === 'train'}
            createEngine={createEngine}
            total={total}
            analysed={stored.analysed}
            analysing={analysing}
            sync={sync}
            answerGuardMs={answerGuardMs}
            startRequest={startRequest}
            onRetrySync={syncNow}
            onSessionChange={setInSession}
            onShowGames={() => showView('games')}
          />
        </div>
      )}
      {store && (
        <div hidden={view !== 'games'}>
          <p className="intro">Import your games, find your mistakes, and train on them.</p>
          <InstallHint store={store} />
          <ImportPanel
            store={store}
            username={username}
            onUsernameChange={setUsername}
            range={range}
            onChange={importEnded}
            onRunning={setImporting}
          />
          <AnalysisPanel
            store={store}
            total={total}
            analysed={stored.analysed}
            failed={stored.failed}
            outdated={stored.outdated}
            createEngine={createEngine}
            classify={classify}
            onChange={refresh}
            onDone={analysisEnded}
            ready={sync.wanted ? null : ready}
            inSession={inSession}
            onTrain={startTraining}
            onRunning={reportAnalysing}
          />
          <DataPanel
            store={store}
            active={view === 'games'}
            revision={gameChanges + sync.version}
            importing={importing}
            inSession={inSession}
            typesPending={typesPending}
            onRestore={restore}
            onRemove={removeGames}
          />
          <MistakeList
            mistakes={stored.mistakes}
            counts={stored.counts}
            analysed={stored.analysed}
            typesPending={typesPending}
            onShowView={showView}
          />
          <GameList games={games} total={total} />
        </div>
      )}
      {store && (
        <div hidden={view !== 'progress'}>
          <ProgressView
            store={store}
            active={view === 'progress'}
            revision={refreshes + sync.version}
            typesPending={typesPending}
            analysing={analysing !== null}
            outdated={stored.outdated}
            refreshIntervalMs={progressRefreshMs}
            onShowView={showView}
          />
        </div>
      )}
    </main>
  )
}

export default App
