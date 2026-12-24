import { Chess } from 'chess.js'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Engine } from '../../lib/analysis/types'
import { EngineDownloadError } from '../../lib/engine/download'
import { matesInOne } from '../../lib/classify/board'
import { legalMove } from '../../lib/training/drills'
import {
  type Explanation,
  captureBefore,
  explainSafeOrBlunder,
  explainSpotThreat,
  findBetterMoveExplainer,
} from '../../lib/training/explain'
import { judgeFindBetterMove, judgeSafeOrBlunder, judgeSpotThreat } from '../../lib/training/judge'
import type { SessionItem } from '../../lib/training/session'
import type {
  DrillResult,
  FindBetterMoveDrill,
  SafeOrBlunderDrill,
  SpotThreatDrill,
  Uci,
} from '../../lib/training/types'
import { type Work, runInSlices, shared, tryNow } from '../../lib/slices'
import { Board, type BoardArrow } from '../board/Board'

/** The one line shown above the board where the user is about to choose a move. */
export const HABIT_PROMPT = 'Before you move: checks, captures, threats. Yours, then theirs.'

interface Props {
  item: SessionItem
  /** The place of this drill in the session, starting at 1. */
  number: number
  /** How many drills the session has. */
  total: number
  /** Gives the engine used to judge moves. Called only when a move needs it. */
  getEngine: () => Promise<Engine>
  /** True while the engine is being downloaded and started. */
  engineLoading?: boolean
  /** Called when the engine failed on a move, so that the next move gets a new one. */
  onEngineFailed: () => void
  /**
   * How long the drill ignores answers after it appears, in milliseconds. A
   * second tap meant for the Next button of the drill before must not count
   * as an answer to this one. Default `ANSWER_GUARD_MS`.
   */
  guardMs?: number
  /** Called once, with the first answer, which is the one that counts. */
  onAnswer: (correct: boolean) => void
  /** Goes on to the next drill, also when this one was skipped without an answer. */
  onNext: () => void
  onEnd: () => void
}

/** The pause before an explanation is worked out ahead, in milliseconds. */
const PREPARE_MS = 300

/** How long a new drill ignores answers, in milliseconds. */
export const ANSWER_GUARD_MS = 400

interface KindProps<T> {
  drill: T
  /** The moves of the game in SAN. */
  moves: string
  getEngine: () => Promise<Engine>
  engineLoading: boolean
  onEngineFailed: () => void
  /** False for a moment after the drill appeared: an answer given then is dropped. */
  accepts: () => boolean
  /** Reports the first answer. Later calls are ignored by the parent. */
  onAnswer: (correct: boolean) => void
  /** The Next button, once there is an answer. It sits in the last place of the row of actions. */
  next: ReactNode
  /** The link to the game, once there is an answer. */
  link: ReactNode
  /** Goes on without an answer. */
  onSkip: () => void
}

/**
 * Does the slow parts of an explanation while the user is thinking, in short
 * stretches and never while a finger or a mouse button is down, so that the
 * board stays smooth.
 */
function usePrepared(work: () => Work<unknown>) {
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    let down = false
    const press = () => (down = true)
    const release = () => (down = false)
    addEventListener('pointerdown', press, { capture: true, passive: true, signal })
    for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, release, { capture: true, signal })
    const timer = setTimeout(() => {
      // Without the preparation the explanation only comes a little later.
      runInSlices(work(), { signal, held: () => down }).catch(() => {})
    }, PREPARE_MS)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [work])
}

/**
 * The explanation of an answer. One that is ready, or nearly, is there with the
 * verdict. The verdict does not wait for one that takes longer: that follows.
 */
function useExplanation(): [Explanation | undefined, (work: Work<Explanation>) => void] {
  const [why, setWhy] = useState<Explanation>()
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  function explain(work: Work<Explanation>) {
    running.current?.abort()
    const nothing = { text: '' }
    try {
      const ready = tryNow(work)
      setWhy(ready?.value)
      if (ready) return
      const abort = new AbortController()
      running.current = abort
      runInSlices(work, { signal: abort.signal }).then(setWhy, () => setWhy(nothing))
    } catch {
      // An answer counts without a reason too.
      setWhy(nothing)
    }
  }
  return [why, explain]
}

/**
 * What follows the verdict: the reason, when there is one to give, and what
 * the board shows. Both come together, so that nothing moves in between.
 */
function Explained({ text, children }: { text: string; children?: ReactNode }) {
  const start = useRef<HTMLDivElement>(null)
  // It may come after the verdict was brought into view, and makes that part longer.
  useEffect(() => bringIntoView(start.current), [])
  return (
    <div ref={start}>
      {text && <p className="drill-reason">{text}</p>}
      {children && <p className="hint">{children}</p>}
    </div>
  )
}

/** On a small screen the message below the button is brought into view with it. */
function bringIntoView(element: Element | null) {
  const side = element?.closest('.drill-side')
  if (side && typeof side.scrollIntoView === 'function') side.scrollIntoView({ block: 'nearest' })
}

function FindBetterMove({
  drill,
  moves,
  getEngine,
  engineLoading,
  onEngineFailed,
  accepts,
  onAnswer,
  next,
  link,
  onSkip,
}: KindProps<FindBetterMoveDrill>) {
  const [judging, setJudging] = useState(false)
  const [answered, setAnswered] = useState(false)
  const [last, setLast] = useState<{ result: DrillResult; uci: Uci } | null>(null)
  const [why, explain] = useExplanation()
  const [unchecked, setUnchecked] = useState<false | 'engine' | 'download'>(false)
  const [resetKey, setResetKey] = useState(0)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const explainer = useMemo(
    () => findBetterMoveExplainer(drill, () => captureBefore(moves, drill.ply)),
    [drill, moves],
  )
  usePrepared(explainer.prepare)
  const solved = last?.result.correct === true

  async function judge(uci: Uci): Promise<DrillResult> {
    // The stored best move, a mate and the move played need no engine. Nor
    // does any move when there is a mate in one: only a mating move is right.
    const quick = await judgeFindBetterMove(drill, uci)
    if (quick.correct || uci === drill.playedUci || matesInOne(new Chess(drill.fen)).length > 0) return quick
    const controller = new AbortController()
    abort.current = controller
    return judgeFindBetterMove(drill, uci, await getEngine(), { signal: controller.signal })
  }

  async function attempt(uci: Uci) {
    if (!accepts()) {
      // The move is taken back as if it was never made.
      setResetKey((key) => key + 1)
      return
    }
    setJudging(true)
    setUnchecked(false)
    try {
      const result = await judge(uci)
      setLast({ result, uci })
      explain(explainer.explain(uci, result))
      setAnswered(true)
      onAnswer(result.correct)
      // A wrong move is taken back, so the arrows show on the position itself.
      if (!result.correct) setResetKey((key) => key + 1)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      // Without the engine the move can be neither accepted nor refused. The
      // engine may be broken for good, so the next move starts a new one.
      onEngineFailed()
      setUnchecked(error instanceof EngineDownloadError ? 'download' : 'engine')
      setResetKey((key) => key + 1)
    } finally {
      setJudging(false)
    }
  }

  const reply = why?.replyUci
  const arrows: BoardArrow[] =
    last && !last.result.correct
      ? [
          { uci: last.result.showUci ?? drill.bestUci, tone: 'good', label: 'the best move' },
          { uci: last.uci, tone: 'bad', label: 'your move' },
          ...(reply ? [{ uci: reply, tone: 'neutral' as const, label: 'the reply to your move' }] : []),
        ]
      : []

  return (
    <div className="drill-body">
      <Board
        fen={drill.fen}
        orientation={drill.orientation}
        interactive={!solved}
        onMove={(uci) => void attempt(uci)}
        resetKey={resetKey}
        arrows={arrows}
        label="Chess board, you are to move"
      />
      <div className="drill-side">
        <div className="drill-actions">
          {next}
          {unchecked && !next && (
            <button type="button" className="secondary drill-next" onClick={onSkip}>
              Skip this one
            </button>
          )}
        </div>
        <div role="status" aria-live="polite" aria-atomic="false" className="drill-feedback">
          {judging && <p>{engineLoading ? 'Loading the chess engine...' : 'Checking your move...'}</p>}
          {!judging && last && <p className={last.result.correct ? 'verdict-right' : 'verdict-wrong'}>{last.result.message}</p>}
          {!judging && last && why && (
            <Explained text={why.text}>
              {!last.result.correct && (
                <>
                  Green arrow: the best move. Red arrow: yours.{reply && ' Blue arrow: the reply.'} You can still play
                  the best move.
                </>
              )}
            </Explained>
          )}
        </div>
        {unchecked && (
          <p role="alert" className="error">
            {unchecked === 'download'
              ? 'The chess engine could not be downloaded, so that move does not count. Check your internet connection. '
              : 'The chess engine could not check that move, so it does not count. '}
            Try the move again, try another one, or skip this drill.
          </p>
        )}
        {answered && link}
      </div>
    </div>
  )
}

function SpotThreat({ drill, accepts, onAnswer, next, link }: KindProps<SpotThreatDrill>) {
  const [answer, setAnswer] = useState<{ result: DrillResult; uci: Uci } | null>(null)
  const [why, explain] = useExplanation()
  const [resetKey, setResetKey] = useState(0)

  function attempt(uci: Uci) {
    // The move is taken back: it was never played, it is only the threat.
    setResetKey((key) => key + 1)
    if (!accepts()) return
    const result = judgeSpotThreat(drill, uci)
    setAnswer({ result, uci })
    explain(explainSpotThreat(drill, result.showUci ?? uci))
    onAnswer(result.correct)
  }

  const arrows: BoardArrow[] = []
  if (answer) {
    arrows.push({ uci: answer.result.showUci ?? answer.uci, tone: 'bad', label: 'the threat' })
    if (!answer.result.correct) arrows.push({ uci: answer.uci, tone: 'neutral', label: 'your answer' })
  }

  return (
    <div className="drill-body">
      <Board
        fen={drill.threatFen}
        orientation={drill.orientation}
        interactive={!answer}
        onMove={attempt}
        resetKey={resetKey}
        arrows={arrows}
        label="Chess board, your opponent is to move"
      />
      <div className="drill-side">
        <div className="drill-actions">{next}</div>
        <div role="status" aria-live="polite" aria-atomic="false" className="drill-feedback">
          {answer && (
            <>
              <p className={answer.result.correct ? 'verdict-right' : 'verdict-wrong'}>{answer.result.message}</p>
              {why && (
                <Explained text={why.text}>
                  Red arrow: the threat. In the game it was your move here, so you had one move to deal with it.
                </Explained>
              )}
            </>
          )}
        </div>
        {answer && link}
      </div>
    </div>
  )
}

function SafeOrBlunder({ drill, moves, accepts, onAnswer, next, link }: KindProps<SafeOrBlunderDrill>) {
  const [result, setResult] = useState<DrillResult | null>(null)
  const [why, explain] = useExplanation()
  const explanation = useMemo(() => shared(() => explainSafeOrBlunder(drill, () => captureBefore(moves, drill.ply))), [drill, moves])
  usePrepared(explanation)
  const played = useMemo(() => legalMove(new Chess(drill.fen), drill.candidateUci), [drill])

  function answer(choice: 'safe' | 'blunder') {
    if (!accepts()) return
    const judged = judgeSafeOrBlunder(drill, choice)
    setResult(judged)
    explain(explanation())
    onAnswer(judged.correct)
  }

  // After the answer a blunder is shown as played, with the reply that punishes it.
  const refuted = result !== null && drill.isBlunder && played !== undefined && result.showUci !== undefined
  return (
    <div className="drill-body">
      {refuted ? (
        <Board
          fen={played.after}
          orientation={drill.orientation}
          lastMove={drill.candidateUci}
          lastMoveSan={drill.candidateSan}
          arrows={[{ uci: result.showUci as Uci, tone: 'bad', label: 'the reply that punishes it' }]}
          label={`Chess board after ${drill.candidateSan}`}
        />
      ) : (
        <Board
          fen={drill.fen}
          orientation={drill.orientation}
          arrows={[{ uci: drill.candidateUci, tone: 'neutral', label: 'the move you are about to play' }]}
          label="Chess board, you are to move"
        />
      )}
      <div className="drill-side">
        {/* The answers take the first two places of the row and Next the
            third, so a second tap on Next never lands on an answer. */}
        <div className="drill-actions" role="group" aria-label={`Is ${drill.candidateSan} safe?`}>
          {!result && (
            <>
              <button type="button" onClick={() => answer('safe')}>
                Safe
              </button>
              <button type="button" onClick={() => answer('blunder')}>
                Blunder
              </button>
            </>
          )}
          {next}
        </div>
        <div role="status" aria-live="polite" aria-atomic="false" className="drill-feedback">
          {result && <p className={result.correct ? 'verdict-right' : 'verdict-wrong'}>{result.message}</p>}
          {result && why && (
            <Explained text={why.text}>
              {refuted && <>The board shows the position after {drill.candidateSan}. Red arrow: the reply.</>}
            </Explained>
          )}
        </div>
        {result && link}
      </div>
    </div>
  )
}

function promptOf(item: SessionItem): string {
  const { drill } = item
  if (drill.kind === 'find-better-move') return `You played ${drill.playedSan} here. Find a better move.`
  if (drill.kind === 'spot-threat') return 'Your opponent is to move. What are they threatening?'
  return `You are about to play ${drill.candidateSan}. Is it safe?`
}

/** Shown in place of the habit prompt in the drill where the user moves for the opponent. */
const THREAT_INSTRUCTION = "Play your opponent's move on the board."

/** One drill of a session: the prompt, the board, the answer and what follows it. */
export function DrillView({
  item,
  number,
  total,
  getEngine,
  engineLoading = false,
  onEngineFailed,
  guardMs = ANSWER_GUARD_MS,
  onAnswer,
  onNext,
  onEnd,
}: Props) {
  const { drill, game } = item
  const heading = useRef<HTMLHeadingElement>(null)
  const nextButton = useRef<HTMLButtonElement>(null)
  const [answered, setAnswered] = useState(false)

  // A new drill starts at its prompt, for the keyboard and for screen readers.
  const [shownAt] = useState(() => Date.now())
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  const accepts = () => Date.now() - shownAt >= guardMs
  // After the answer Enter goes on to the next drill.
  useEffect(() => {
    if (!answered) return
    nextButton.current?.focus()
    bringIntoView(nextButton.current)
  }, [answered])

  function answer(correct: boolean) {
    if (answered) return
    setAnswered(true)
    onAnswer(correct)
  }

  const next = answered ? (
    <button type="button" className="drill-next" ref={nextButton} onClick={onNext}>
      Next
    </button>
  ) : null
  const link =
    game.source === 'lichess' ? (
      <p className="drill-link">
        <a href={`https://lichess.org/${game.id}#${drill.ply}`} target="_blank" rel="noopener">
          Open game on Lichess
        </a>
      </p>
    ) : null

  const kindProps = {
    moves: game.moves,
    getEngine,
    engineLoading,
    onEngineFailed,
    accepts,
    onAnswer: answer,
    next,
    link,
    onSkip: onNext,
  }
  return (
    <div className="drill">
      <div className="drill-top">
        <p className="drill-progress">
          Drill {number} of {total}
        </p>
        <button type="button" className="secondary small" onClick={onEnd}>
          End session
        </button>
      </div>
      <h3 className="drill-prompt" tabIndex={-1} ref={heading}>
        {promptOf(item)}
      </h3>
      <p className="habit">{drill.kind === 'spot-threat' ? THREAT_INSTRUCTION : HABIT_PROMPT}</p>
      {drill.kind === 'find-better-move' && <FindBetterMove drill={drill} {...kindProps} />}
      {drill.kind === 'spot-threat' && <SpotThreat drill={drill} {...kindProps} />}
      {drill.kind === 'safe-or-blunder' && <SafeOrBlunder drill={drill} {...kindProps} />}
    </div>
  )
}
