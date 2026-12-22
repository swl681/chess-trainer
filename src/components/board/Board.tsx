import { Chessground } from 'chessground'
import type { Api } from 'chessground/api'
import type { Config } from 'chessground/config'
import type { Key } from 'chessground/types'
import { type FormEvent, type KeyboardEvent, type MouseEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import 'chessground/assets/chessground.base.css'
import 'chessground/assets/chessground.brown.css'
import 'chessground/assets/chessground.cburnett.css'
import './board.css'
import type { BoardColor, Uci } from '../../lib/training/types'
import {
  PROMOTION_PIECES,
  type PromotionPiece,
  describeArrows,
  describePieces,
  describePosition,
  fenAfter,
  inCheck,
  isPromotion,
  legalDests,
  parseTypedMove,
  parseUci,
  pieceName,
  promotionPreviewFen,
  sideToMove,
  toUci,
  uciToSan,
} from './moves'

/** An arrow drawn on the board, for example the best move or a refutation. */
export interface BoardArrow {
  /** The move the arrow follows, in UCI. A promotion letter is ignored. */
  uci: Uci
  /** Green for good, red for bad, blue for neutral. */
  tone: 'good' | 'bad' | 'neutral'
  /**
   * What the arrow means, in a few words ("best move"), for the text read to
   * screen readers. Without it a good or bad arrow is called just that.
   */
  label?: string
}

/** The props of {@link Board}. */
export interface BoardProps {
  /** The position to show, as a FEN. */
  fen: string
  /** The side shown at the bottom of the board. */
  orientation: BoardColor
  /**
   * When true the side to move in `fen` may make one move. When false, or
   * left out, the board only shows the position.
   */
  interactive?: boolean
  /**
   * Called once with each legal move the user makes, in UCI ("g1f3", "e7e8q",
   * castling as "e1g1"). The board then shows the move as made and takes no
   * further moves until `fen` or `resetKey` changes.
   */
  onMove?: (uci: Uci) => void
  /**
   * Change this value (for example count up) to put the board back to `fen`
   * after a move the parent does not keep. Not needed when `fen` itself changes.
   */
  resetKey?: string | number
  /** The move that led to `fen`, in UCI. Its two squares are highlighted. */
  lastMove?: Uci
  /**
   * The same move in SAN ("Nf3"), read to screen readers. Without it the
   * move is described in words from `lastMove`.
   */
  lastMoveSan?: string
  /** Arrows to draw on the board. */
  arrows?: readonly BoardArrow[]
  /** The accessible name of the board. "Chess board" when left out. */
  label?: string
}

const ARROW_BRUSHES = { good: 'green', bad: 'red', neutral: 'blue' } as const

const PROMOTION_GLYPHS: Record<PromotionPiece, string> = { q: '♛', r: '♜', b: '♝', n: '♞' }

/** What the user has done on the current position. `key` ties it to that position. */
interface Local {
  key: string
  /** A move reported to the parent that the parent has not answered yet. */
  pending?: { uci: Uci; fen: string; san: string | null }
  /** A pawn waiting on the last rank for the promotion picker. */
  promotion?: { from: string; to: string }
  /** The message for an illegal typed move. */
  error?: string
}

function moveSquares(uci: Uci | undefined): [Key, Key] | undefined {
  const parsed = uci ? parseUci(uci) : null
  return parsed ? [parsed.from, parsed.to] : undefined
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * An interactive chess board. It shows `fen`, lets the side to move make one
 * legal move by tapping two squares, by dragging, or by typing the move, and
 * reports it through `onMove`. The parent then decides the next position.
 */
export function Board({
  fen,
  orientation,
  interactive = false,
  onMove,
  resetKey,
  lastMove,
  lastMoveSan,
  arrows,
  label = 'Chess board',
}: BoardProps) {
  const host = useRef<HTMLDivElement>(null)
  const api = useRef<Api | null>(null)
  const picker = useRef<HTMLDivElement>(null)
  const moveInput = useRef<HTMLInputElement>(null)
  const descriptionId = useId()
  const errorId = useId()
  // The typed text belongs to one `fen` and is gone when the position changes.
  const [typedFor, setTypedFor] = useState({ fen, text: '' })
  const typed = typedFor.fen === fen ? typedFor.text : ''
  const setTyped = (text: string) => setTypedFor({ fen, text })

  // Moves, the picker and the error belong to one position: a new `fen` or
  // `resetKey` makes them stale without an effect having to clear them.
  const key = `${resetKey ?? ''}|${fen}`
  const [stored, setLocal] = useState<Local>({ key })
  const local: Local = stored.key === key ? stored : { key }
  const { pending, error } = local
  // A board that stops taking moves drops a promotion that was not finished,
  // for good: taking moves again later starts from the position.
  if (!interactive && stored.promotion) setLocal({ ...stored, promotion: undefined })
  const promotion = interactive ? local.promotion : undefined

  // Nothing to play when the game is over or the FEN cannot be read.
  const dests = useMemo(() => legalDests(fen), [fen])
  const canMove = interactive && !pending && !promotion && dests.size > 0
  // The position by the rules: what is described, and where check is looked for.
  const shownFen = pending?.fen ?? fen
  // The pieces as drawn. While the picker is open the pawn waits on its target
  // square, which is no legal position, so only chessground is given this one.
  const piecesFen = promotion ? promotionPreviewFen(fen, promotion.from, promotion.to) : shownFen
  const shownLastMove = pending?.uci ?? lastMove
  const shownLastMoveSan = pending ? (pending.san ?? undefined) : lastMoveSan

  /** Reports a legal move and shows it as made until the parent answers. */
  function commit(uci: Uci) {
    const after = fenAfter(fen, uci)
    if (!after) return
    setLocal({ key, pending: { uci, fen: after, san: uciToSan(fen, uci) } })
    onMove?.(uci)
  }

  /** Runs when chessground has moved a piece for the user. */
  function boardMoved(from: string, to: string) {
    if (!canMove) {
      // Nothing changes here, so ask for the render that puts the piece back.
      setLocal({ ...local })
      return
    }
    if (isPromotion(fen, from, to)) setLocal({ key, promotion: { from, to } })
    else commit(toUci(from, to))
  }

  // Chessground keeps the handler it was created with, so that one handler
  // looks up the newest `boardMoved` here.
  const applied = useRef<{ instance: Api; config: Config; key: string } | null>(null)
  const moved = useRef(boardMoved)
  useEffect(() => {
    moved.current = boardMoved
  })

  // True while the board has no size on the page, as under a parent with `hidden`.
  const [sizeless, setSizeless] = useState(false)

  // As text, so a parent that builds a new array on every render costs nothing.
  // A board without a size gets no arrows: chessground cannot place them there
  // and would fill the console with errors about it. They follow when it is shown.
  const arrowList = sizeless ? '' : (arrows ?? []).map(({ uci, tone }) => `${uci}:${tone}`).join(' ')

  const config = useMemo<Config>(() => {
    const turn = sideToMove(shownFen)
    return {
      fen: piecesFen,
      orientation,
      turnColor: turn,
      check: inCheck(shownFen) ? turn : false,
      lastMove: moveSquares(shownLastMove),
      movable: {
        color: canMove ? turn : undefined,
        dests: canMove ? dests : new Map(),
      },
      drawable: {
        autoShapes: arrowList.split(' ').flatMap((arrow) => {
          const [uci, tone] = arrow.split(':')
          const squares = moveSquares(uci)
          return squares ? [{ orig: squares[0], dest: squares[1], brush: ARROW_BRUSHES[tone as BoardArrow['tone']] }] : []
        }),
      },
    }
  }, [shownFen, piecesFen, orientation, shownLastMove, canMove, dests, arrowList])

  // One chessground instance for the life of the component. Under StrictMode
  // the first instance is destroyed and a second one takes over the element.
  useEffect(() => {
    const element = host.current
    if (!element) return
    const instance = Chessground(element, {
      // Never chessground's own view-only mode: it would leave out the pointer
      // listeners for good. A board that takes no moves has no movable colour,
      // and its squares ignore the pointer (see board.css).
      viewOnly: false,
      coordinates: true,
      autoCastle: true,
      highlight: { lastMove: true, check: true },
      animation: { enabled: true, duration: 200 },
      movable: {
        free: false,
        showDests: true,
        rookCastle: false,
        events: {
          after: (from, to) => {
            // Chessground has moved the piece itself and no longer matches what
            // it was last told, so the next render must tell it again.
            applied.current = null
            moved.current(from, to)
          },
        },
      },
      premovable: { enabled: false },
      predroppable: { enabled: false },
      draggable: { enabled: true, showGhost: true },
      selectable: { enabled: true },
      // Arrows come from the `arrows` prop only, the user does not draw.
      drawable: { enabled: false, visible: true },
    })
    api.current = instance
    // Chessground remembers where the board is on the page and only forgets it
    // on a scroll or a resize. The board also moves when something appears
    // above it, so forget the place just before chessground reads a pointer.
    const forgetPlace = () => instance.state.dom.bounds.clear()
    element.addEventListener('touchstart', forgetPlace, { capture: true, passive: true })
    element.addEventListener('mousedown', forgetPlace, { capture: true, passive: true })
    // Arrows are worked out for the size of the board, and chessground's own
    // resize handling moves the pieces only. So the arrows are held back while
    // the board has no size (see `sizeless`), and when it gets one again
    // everything is drawn again for that size.
    let hadSize = element.getBoundingClientRect().width > 0
    const sizeWatch =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            const hasSize = (entries.at(-1)?.contentRect.width ?? 0) > 0
            if (hasSize && !hadSize && !instance.state.dom.destroyed) {
              forgetPlace()
              instance.state.dom.redraw()
            }
            hadSize = hasSize
            setSizeless(!hasSize)
          })
    sizeWatch?.observe(element)
    return () => {
      sizeWatch?.disconnect()
      element.removeEventListener('touchstart', forgetPlace, { capture: true })
      element.removeEventListener('mousedown', forgetPlace, { capture: true })
      instance.destroy()
      if (api.current === instance) api.current = null
      element.replaceChildren()
    }
  }, [])

  // Declared after the effect above, so the instance exists when this runs.
  // It runs after every render and tells chessground only what is news to it.
  useEffect(() => {
    const instance = api.current
    if (!instance) return
    // Nothing is known to be applied after a move made on the board, or to a new instance.
    const known = applied.current?.instance === instance
    const sameKey = known && applied.current?.key === key
    const sameConfig = known && applied.current?.config === config
    // A new position starts clean: no square selected, no drag under way.
    if (known && !sameKey) instance.cancelMove()
    // A move made on the board must be answered even when the parent's answer
    // leaves this configuration the same as before the move, as it does when
    // `onMove` changes `resetKey` straight away.
    if (!sameKey || !sameConfig) instance.set(config)
    applied.current = { instance, config, key }
  })

  // The picker is a modal dialog: it takes the focus, and gives it back.
  const pickerOpen = promotion !== undefined
  const closedByKeyboard = useRef(false)
  useEffect(() => {
    if (!pickerOpen) return
    const before = document.activeElement
    closedByKeyboard.current = false
    picker.current?.querySelector('button')?.focus()
    return () => giveFocusBack(before)
  }, [pickerOpen])

  /** Runs when the picker has closed: the focus goes back to where it was. */
  function giveFocusBack(before: Element | null) {
    // Leave the focus alone when it has already gone somewhere else.
    if (document.activeElement && document.activeElement !== document.body) return
    if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus()
    // A phone would open its keyboard for the input, so only a keyboard user is sent there.
    else if (closedByKeyboard.current && moveInput.current) moveInput.current.focus()
    else host.current?.focus()
  }

  function choosePromotion(piece: PromotionPiece, event: MouseEvent) {
    if (!interactive || !promotion) return
    // A click without a pointer comes from Enter or Space.
    closedByKeyboard.current = event.detail === 0
    commit(toUci(promotion.from, promotion.to, piece))
  }

  function cancelPromotion(byKeyboard: boolean) {
    closedByKeyboard.current = byKeyboard
    setLocal({ key })
  }

  function pickerKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      cancelPromotion(true)
      return
    }
    if (event.key !== 'Tab') return
    // Tab goes round inside the picker while it is open.
    const buttons = Array.from(picker.current?.querySelectorAll('button') ?? [])
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length
    event.preventDefault()
    buttons[index === -1 ? 0 : next]?.focus()
  }

  function submitTyped(event: FormEvent) {
    event.preventDefault()
    if (!canMove) return
    const result = parseTypedMove(fen, typed)
    if (!result.ok) {
      setLocal({ key, error: result.error })
      return
    }
    setTyped('')
    commit(result.uci)
  }

  return (
    <div className="board">
      <div className={canMove ? 'board-frame' : 'board-frame board-fixed'}>
        {/* Chessground adds classes of its own here, so this class list never changes. */}
        <div
          ref={host}
          className="board-squares cg-wrap"
          tabIndex={-1}
          role="img"
          aria-label={label}
          aria-describedby={descriptionId}
        />
        {promotion && (
          <div
            ref={picker}
            className="board-promotion"
            role="dialog"
            aria-modal="true"
            aria-label="Promote pawn to"
            onKeyDown={pickerKeyDown}
          >
            {PROMOTION_PIECES.map((piece) => (
              <button key={piece} type="button" onClick={(event) => choosePromotion(piece, event)}>
                <span aria-hidden="true">{PROMOTION_GLYPHS[piece]} </span>
                {capitalise(pieceName(piece))}
              </button>
            ))}
            <button type="button" className="secondary" onClick={(event) => cancelPromotion(event.detail === 0)}>
              Cancel
            </button>
          </div>
        )}
      </div>
      <div id={descriptionId} className="board-hidden">
        <p aria-live="polite">{describePosition(shownFen, shownLastMove, shownLastMoveSan)}</p>
        <p>{describePieces(shownFen)}</p>
        {arrows && arrows.length > 0 && <p>{describeArrows(arrows)}</p>}
      </div>
      {interactive && (
        <form className="board-move-form" onSubmit={submitTyped} noValidate>
          <label>
            Your move
            <input
              ref={moveInput}
              type="text"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder="Nf3 or g1f3"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </label>
          <button type="submit" disabled={!canMove}>
            Play move
          </button>
          {error && (
            <p id={errorId} className="error board-move-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  )
}
