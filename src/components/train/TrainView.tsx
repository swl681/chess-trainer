import { useCallback, useEffect, useRef, useState } from 'react'
import type { Engine, EngineFactory } from '../../lib/analysis/types'
import type { GameStore } from '../../lib/store'
import type { SyncResult } from '../../lib/training/cardSync'
import { RETRY_MINUTES, isDue, review, summarise, type CardSummary } from '../../lib/training/scheduler'
import {
  SESSION_NEW_LIMIT,
  SESSION_SIZE,
  createDrillLoader,
  loadDueCards,
  planSession,
  tallySession,
  untilText,
  type SessionAnswer,
  type SessionItem,
  type SessionTally,
} from '../../lib/training/session'
import type { DrillKind } from '../../lib/training/types'
import { DrillView } from './DrillView'

/** Where the card sync of the app stands, as far as this screen needs to know. */
export interface SyncState {
  /** True while cards are being brought in step with the games. */
  running: boolean
  /** The outcome of the last finished run, when there was one. */
  result: SyncResult | null
  /** Counts up whenever the cards may have changed. */
  version: number
  /** True when the last run ended with an error. */
  failed: boolean
}

interface Props {
  store: GameStore
  /** False while another screen is shown and this one is only kept in place. */
  active: boolean
  /** Starts the engine that judges moves. Called only when a move needs it. */
  createEngine: EngineFactory
  /** All stored games. */
  total: number
  /** Stored games that have an analysis. */
  analysed: number
  /** How far a running analysis is, or null when none runs. */
  analysing: { done: number; total: number } | null
  sync: SyncState
  /** How long a new drill ignores answers, in milliseconds. */
  answerGuardMs?: number
  /** Counts up when the user asks for a session on another screen. An open session just goes on. */
  startRequest?: number
  /** Called when the user asks for the card sync to be tried again. */
  onRetrySync: () => void
  /** Called when a drill session starts and when it ends. */
  onSessionChange: (open: boolean) => void
  /** Called when the user asks for the Games screen. */
  onShowGames: () => void
}

/** What the stored cards say right now. */
interface Overview {
  summary: CardSummary
  /** Cards that could be practised now: due ones and new ones. */
  ready: number
  /** When the next card that is not due yet becomes due. */
  nextDue?: number
  at: number
}

type Phase =
  | { kind: 'overview' }
  | { kind: 'loading' }
  | { kind: 'session'; items: SessionItem[]; index: number }
  | { kind: 'summary'; tally: SessionTally }

const KIND_NAMES: Record<DrillKind, string> = {
  'find-better-move': 'find a better move',
  'spot-threat': 'spot the threat',
  'safe-or-blunder': 'safe or blunder',
}

/** The longest delay a browser timer takes. */
const MAX_TIMER_MS = 2_000_000_000

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

/** The training screen: what is waiting, one session of drills, and how it went. */
export function TrainView({
  store,
  active,
  createEngine,
  total,
  analysed,
  analysing,
  sync,
  answerGuardMs,
  startRequest = 0,
  onRetrySync,
  onSessionChange,
  onShowGames,
}: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'overview' })
  const [overview, setOverview] = useState<Overview | null>(null)
  const [reload, setReload] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const answers = useRef<SessionAnswer[]>([])
  /** The saving of answers, one after the other. Never rejects. */
  const saving = useRef<Promise<void>>(Promise.resolve())
  const heading = useRef<HTMLHeadingElement>(null)

  // One engine for the session, started by the first move that needs it.
  const engine = useRef<Promise<Engine> | null>(null)
  const [engineLoading, setEngineLoading] = useState(false)
  const getEngine = useCallback(() => {
    if (!engine.current) {
      const starting = createEngine()
      engine.current = starting
      setEngineLoading(true)
      const ended = () => {
        if (engine.current === starting) setEngineLoading(false)
      }
      starting.then(ended, () => {
        ended()
        // A failed start is forgotten, so the next move tries again.
        if (engine.current === starting) engine.current = null
      })
    }
    return engine.current
  }, [createEngine])
  const disposeEngine = useCallback(() => {
    const started = engine.current
    engine.current = null
    setEngineLoading(false)
    started?.then(
      (instance) => instance.dispose(),
      () => {},
    )
  }, [])
  useEffect(() => disposeEngine, [disposeEngine])

  // The app holds back other work while a session is open.
  const sessionOpen = phase.kind === 'session'
  useEffect(() => {
    onSessionChange(sessionOpen)
  }, [sessionOpen, onSessionChange])

  const inSession = phase.kind === 'session' || phase.kind === 'loading'
  useEffect(() => {
    if (inSession || !active) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // The last answer of a session may still be on its way into storage.
    saving.current
      .then(() => store.listCards())
      .then((cards) => {
        if (cancelled) return
        const at = Date.now()
        const summary = summarise(cards, at)
        const later = cards.filter((card) => !isDue(card, at)).map((card) => card.dueAt)
        const nextDue = later.length > 0 ? Math.min(...later) : undefined
        setOverview({ summary, ready: cards.length - later.length, nextDue, at })
        // The screen brings itself up to date when the next card falls due.
        if (nextDue !== undefined) {
          timer = setTimeout(() => setReload((n) => n + 1), Math.min(nextDue - at + 1000, MAX_TIMER_MS))
        }
      })
      .catch(() => {
        if (!cancelled) setFailure("Your drills could not be read from this browser's storage.")
      })
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [store, sync.version, reload, inSession, active])

  async function start() {
    setFailure(null)
    // The counts are out of date from here on. They are read again after the session.
    setOverview(null)
    setPhase({ kind: 'loading' })
    try {
      await saving.current
      const now = Date.now()
      const items = await planSession(await loadDueCards(store, now), now, createDrillLoader(store))
      answers.current = []
      if (items.length > 0) {
        setPhase({ kind: 'session', items, index: 0 })
      } else {
        // The cards that were due have no drill any more, or were answered in another tab.
        setFailure('No drill is ready right now.')
        setReload((n) => n + 1)
        setPhase({ kind: 'overview' })
      }
    } catch {
      setFailure('The session could not be prepared.')
      setPhase({ kind: 'overview' })
    }
  }

  const seenRequest = useRef(startRequest)
  useEffect(() => {
    if (seenRequest.current === startRequest) return
    seenRequest.current = startRequest
    if (phase.kind === 'overview' || phase.kind === 'summary') queueMicrotask(() => void start())
  })

  function finish() {
    disposeEngine()
    setPhase(answers.current.length > 0 ? { kind: 'summary', tally: tallySession(answers.current) } : { kind: 'overview' })
  }

  // Leaving a session puts the focus on the heading of what is shown next.
  const wasInSession = useRef(false)
  useEffect(() => {
    if (wasInSession.current && phase.kind !== 'session') heading.current?.focus()
    wasInSession.current = phase.kind === 'session'
  }, [phase.kind])

  /** Saves the card at once, so that closing the page loses nothing. */
  function answered(item: SessionItem, correct: boolean) {
    answers.current.push({ kind: item.drill.kind, correct })
    saving.current = saving.current
      .then(() => store.getCard(item.card.id))
      // The stored card and not the one the session began with: another tab may have answered it since.
      // A card that was deleted meanwhile, because its drill no longer exists, stays deleted.
      .then((stored) => (stored ? store.putCards([review(stored, correct, Date.now())]) : undefined))
      .catch(() => {
        setFailure('That answer could not be saved, so this drill will come back as if it was not answered.')
      })
  }

  if (phase.kind === 'session') {
    const item = phase.items[phase.index]
    const last = phase.index === phase.items.length - 1
    return (
      <section className="panel train" aria-labelledby="train-heading">
        <h2 id="train-heading" className="train-session-heading" tabIndex={-1}>
          Train
        </h2>
        <DrillView
          key={item.drill.id}
          item={item}
          number={phase.index + 1}
          total={phase.items.length}
          getEngine={getEngine}
          engineLoading={engineLoading}
          onEngineFailed={disposeEngine}
          guardMs={answerGuardMs}
          onAnswer={(correct) => answered(item, correct)}
          onNext={() => {
            // A message about the drill that is left does not follow to the next one.
            setFailure(null)
            if (last) finish()
            else setPhase({ ...phase, index: phase.index + 1 })
          }}
          onEnd={finish}
        />
        {failure && (
          <p role="alert" className="error">
            {failure}
          </p>
        )}
      </section>
    )
  }

  const summary = overview?.summary
  const ready = overview?.ready ?? 0
  const nextDue = overview?.nextDue
  return (
    <section className="panel train" aria-labelledby="train-heading">
      <h2 id="train-heading" tabIndex={-1} ref={heading}>
        {phase.kind === 'summary' ? 'Session finished' : 'Train'}
      </h2>

      {phase.kind === 'summary' && (
        <div className="session-summary">
          <p>
            <strong>
              {phase.tally.correct} of {count(phase.tally.total, 'drill', 'drills')} right
            </strong>{' '}
            at the first try.
          </p>
          {phase.tally.missed.length > 0 && (
            <>
              <p>Missed:</p>
              <ul aria-label="Missed drills by kind">
                {phase.tally.missed.map((entry) => (
                  <li key={entry.kind}>
                    {entry.count} {KIND_NAMES[entry.kind]}
                  </li>
                ))}
              </ul>
              <p>
                {count(phase.tally.again, 'drill comes', 'drills come')} back in {RETRY_MINUTES} minutes.
              </p>
            </>
          )}
        </div>
      )}

      {summary && summary.total > 0 && (
        <>
          <ul className="counts" aria-label="Your drills">
            <li>
              <strong>{summary.due.toLocaleString()}</strong> to review now
            </li>
            <li>
              <strong>{summary.new.toLocaleString()}</strong> new in reserve
            </li>
            <li>
              <strong>{summary.learning.toLocaleString()}</strong> still being learned
            </li>
            <li>
              <strong>{summary.mature.toLocaleString()}</strong> well known
            </li>
          </ul>
          {ready > 0 ? (
            <>
              <div className="actions">
                <button type="button" disabled={phase.kind === 'loading'} onClick={() => void start()}>
                  {phase.kind === 'summary' ? 'Start another session' : 'Start training'}
                </button>
              </div>
              <p className="hint">
                A session has up to {SESSION_SIZE} drills from your own games, at most {SESSION_NEW_LIMIT} of them new.
                {summary.new > 0 &&
                  ' New drills from your newest games come first. There is no need to get through all of the new ones.'}
              </p>
            </>
          ) : (
            <p>
              Nothing is due right now.
              {nextDue !== undefined && ` The next drill is due ${untilText(nextDue - (overview?.at ?? 0))}.`} Analyse
              more games to get new drills.
            </p>
          )}
        </>
      )}

      {summary && summary.total === 0 && phase.kind !== 'summary' && (
        <NothingToTrain
          total={total}
          analysed={analysed}
          analysing={analysing}
          sync={sync}
          onShowGames={onShowGames}
        />
      )}
      {sync.failed && !sync.running && (
        <div role="alert" className="error">
          <p>Your drills could not be brought up to date with your games.</p>
          <div className="actions">
            <button type="button" className="secondary" onClick={onRetrySync}>
              Try again
            </button>
          </div>
        </div>
      )}
      {sync.result !== null && sync.result.failed > 0 && (
        <p className="hint">
          {count(sync.result.failed, 'game', 'games')} could not be turned into drills because of an error in the app.
        </p>
      )}

      <div role="status" aria-live="polite">
        {phase.kind === 'loading' && <p>Preparing your session...</p>}
        {phase.kind !== 'loading' && sync.running && summary && summary.total > 0 && (
          <p className="hint">Looking for new drills in your games...</p>
        )}
      </div>
      {failure && (
        <p role="alert" className="error">
          {failure}
        </p>
      )}
    </section>
  )
}

interface NothingProps {
  total: number
  analysed: number
  analysing: { done: number; total: number } | null
  sync: SyncState
  onShowGames: () => void
}

/** Says why there is nothing to train and what to do about it. */
function NothingToTrain({ total, analysed, analysing, sync, onShowGames }: NothingProps) {
  let message: string
  if (total === 0) {
    message = 'There is nothing to train yet. Import your games on the Games screen first, then analyse them.'
  } else if (analysing) {
    return (
      <p role="status">
        Your games are being analysed...
        {analysing.total > 0 && ` ${analysing.done.toLocaleString()} of ${count(analysing.total, 'game', 'games')} done.`}{' '}
        Drills appear here as soon as a finished game gives some.
      </p>
    )
  } else if (analysed === 0) {
    message =
      'Your games are not analysed yet. Start the analysis on the Games screen. Drills are made from the mistakes it finds.'
  } else if (sync.failed && !sync.running) {
    // The alert below says what happened and offers to try again.
    return null
  } else if (sync.running || !sync.result) {
    return <p role="status">Preparing your drills...</p>
  } else if (sync.result.trainable === 0 && sync.result.unknownSide > 0) {
    message =
      'The app does not know which side you played in your analysed games, so it cannot make drills from them. ' +
      'This happens with uploaded PGN files when no username was typed in, or when it matches neither player. ' +
      'To fix it, type your name on the Games screen as it appears in the files and upload them again, or import the games with your Lichess username.'
  } else {
    message =
      analysed < total
        ? 'The games analysed so far gave no drills. Analyse the rest of your games on the Games screen.'
        : 'Your analysed games gave no drills. Import more games on the Games screen and analyse them.'
  }
  return (
    <>
      <p>{message}</p>
      <div className="actions">
        <button type="button" onClick={onShowGames}>
          Go to Games
        </button>
      </div>
    </>
  )
}
