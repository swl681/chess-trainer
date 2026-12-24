import { useEffect, useRef, useState } from 'react'
import { EngineFailedError, runAnalysisQueue, type QueueProgress, type QueueResult } from '../lib/analysis/analysisQueue'
import type { Classifier } from '../lib/analysis/mistakeDetails'
import type { EngineFactory } from '../lib/analysis/types'
import { EngineDownloadError } from '../lib/engine/download'
import type { GameStore } from '../lib/store'

/** While analysis runs, the rest of the screen is refreshed at most this often. */
const REFRESH_MS = 1000

/** During a run training is offered only when a session would have this many drills. The end of the run offers any. */
export const WORTH_A_SESSION = 5

type Status =
  | { kind: 'idle' }
  | { kind: 'running'; progress: QueueProgress | null }
  | { kind: 'done'; result: QueueResult }
  | { kind: 'error'; message: string }

function games(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'game' : 'games'}`
}

function errorMessage(error: unknown): string {
  const saved = 'The games analysed so far are saved.'
  if (error instanceof EngineFailedError) {
    if (error.cause instanceof EngineDownloadError) {
      return `The chess engine could not be downloaded, so the analysis was paused. Check your internet connection. ${saved} Start again to continue.`
    }
    const what = error.phase === 'start' ? 'could not be started' : 'is not working'
    return `The chess engine ${what}, so the analysis was paused. ${saved} Start again to continue.`
  }
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return "This browser's storage is full, so no more analysis can be saved."
  }
  return `The analysis failed. ${saved} Start again to continue.`
}

/** Where the run is, in words. Shown next to the progress bar, not announced. */
function describeProgress(progress: QueueProgress | null): string {
  if (!progress || progress.total === 0) return ''
  const game = Math.min(progress.done + 1, progress.total)
  const current = progress.current
  const position = current && current.positions > 0 ? `, position ${current.position} of ${current.positions}` : ''
  return `Game ${game.toLocaleString()} of ${progress.total.toLocaleString()}${position}.`
}

/** Finished games plus the finished share of the game in progress. */
function progressValue(progress: QueueProgress): number {
  const current = progress.current
  const part = current && current.positions > 0 ? current.position / current.positions : 0
  return Math.min(progress.done + part, progress.total)
}

interface Props {
  store: GameStore
  /** All stored games. */
  total: number
  /** Stored games that have an analysis, including the ones that could not be analysed. */
  analysed: number
  /** Stored games that could not be analysed. */
  failed: number
  /** Analysed games that are due to be analysed again, for example because the analysis was improved since. */
  outdated: number
  /** Starts the engine. */
  createEngine: EngineFactory
  /** Labels each flagged move, when a classifier is available. */
  classify?: Classifier
  /** Called when stored analyses may have changed. */
  onChange: () => void
  /** Called when a run has ended, however it ended. */
  onDone?: () => void
  /** How many drills a session started now would have. Null while they are being counted or made. */
  ready: number | null
  /** Whether a drill session is open, so that training is continued and not started. */
  inSession: boolean
  /** Called when the user wants to train. */
  onTrain: () => void
  /** Called with how far a run is each time a game is finished, and with null when the run ends. */
  onRunning?: (progress: { done: number; total: number } | null) => void
}

/** Runs the analysis of the stored games and shows how far it is. */
export function AnalysisPanel({
  store,
  total,
  analysed,
  failed,
  outdated,
  createEngine,
  classify,
  onChange,
  onDone,
  onRunning,
  ready,
  inSession,
  onTrain,
}: Props) {
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  /** The engine is being downloaded and started, and nothing else can go on meanwhile. */
  const [loadingEngine, setLoadingEngine] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const running = status.kind === 'running'
  const ended = status.kind === 'done' || status.kind === 'error'
  // A count that is under way during a run does not take the last one off the screen.
  const [drills, setDrills] = useState(ready)
  if (ready !== null && ready !== drills) setDrills(ready)
  const known = running ? drills : ready
  const offered = known !== null && (ended ? known > 0 : running && (inSession || known >= WORTH_A_SESSION))
  const waiting = Math.max(0, total - analysed) + outdated

  // Leaving the screen stops the run. Finished games are already saved.
  useEffect(() => () => abort.current?.abort(), [])

  async function start() {
    const controller = new AbortController()
    abort.current = controller
    let refreshed = Date.now()
    let done = 0
    setStatus({ kind: 'running', progress: null })
    onRunning?.({ done: 0, total: 0 })
    try {
      const result = await runAnalysisQueue({
        store,
        createEngine: async (options) => {
          setLoadingEngine(true)
          try {
            return await createEngine(options)
          } finally {
            setLoadingEngine(false)
          }
        },
        classify,
        signal: controller.signal,
        onProgress: (progress) => {
          setStatus({ kind: 'running', progress })
          if (progress.done !== done || done === 0) onRunning?.({ done: progress.done, total: progress.total })
          if (progress.done > done && Date.now() - refreshed >= REFRESH_MS) {
            refreshed = Date.now()
            onChange()
          }
          done = progress.done
        },
      })
      setStatus({ kind: 'done', result })
    } catch (error) {
      setStatus({ kind: 'error', message: errorMessage(error) })
    } finally {
      abort.current = null
      onChange()
      onRunning?.(null)
      onDone?.()
    }
  }

  return (
    <section className="panel" aria-labelledby="analysis-heading">
      <h2 id="analysis-heading">Analyse games</h2>
      <p>
        {total === 0
          ? 'No games to analyse yet.'
          : `${analysed.toLocaleString()} of ${games(total)} analysed${waiting === 0 ? '. Nothing left to do' : ''}.`}
        {failed > 0 && ` ${games(failed)} could not be analysed and ${failed === 1 ? 'was' : 'were'} skipped.`}
      </p>
      {outdated > 0 && (
        <p>
          {games(outdated)} {outdated === 1 ? 'is' : 'are'} due to be checked again. Until then the results and drills
          from {outdated === 1 ? 'it' : 'them'} stay in use. Drills that no longer apply after the check will be removed.
        </p>
      )}

      <div className="actions">
        <button type="button" disabled={running || waiting === 0} onClick={() => void start()}>
          Start analysis
        </button>
        {running && (
          <button type="button" className="secondary" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        )}
      </div>

      {/* The position counter changes many times a second, so it stays out of
          the live region below. A screen reader gets it from the progress bar. */}
      {running && status.progress && status.progress.total > 0 && (
        <>
          <progress
            aria-label="Analysis progress"
            aria-valuetext={describeProgress(status.progress)}
            max={status.progress.total}
            value={progressValue(status.progress)}
          />
          <p className="progress-text">{describeProgress(status.progress)}</p>
        </>
      )}
      <div role="status" aria-live="polite">
        {running && <p>{loadingEngine ? 'Loading the chess engine...' : 'Analysing your games…'}</p>}
        {status.kind === 'done' && (
          <p>
            {status.result.stopped ? 'Analysis stopped. ' : 'Analysis finished. '}
            {games(status.result.done - status.result.skipped)} analysed.
            {status.result.stopped && ' Start again to continue.'}
          </p>
        )}
        {ended && known === null && <p>Preparing your drills...</p>}
        {ended && known === 0 && <p>No drill is ready to practise right now. The Train screen says what you can do.</p>}
        {ended && offered && <p>Your drills are ready.</p>}
        {running && offered && (
          <p>You can start training already. The analysis goes on meanwhile.</p>
        )}
      </div>
      {status.kind === 'error' && (
        <p role="alert" className="error">
          {status.message}
        </p>
      )}

      {offered && (
        <div className="actions">
          <button type="button" onClick={onTrain}>
            {inSession ? 'Continue training' : 'Start training'}
          </button>
        </div>
      )}

      <p className="hint">
        The analysis runs in this browser. Keep this page open while it works. You can stop at any time and continue
        later.
      </p>
    </section>
  )
}
