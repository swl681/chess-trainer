import { Chessground } from 'chessground'
import type { Api } from 'chessground/api'
import type { Config } from 'chessground/config'
import type { Key } from 'chessground/types'
import { type FormEvent, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import 'chessground/assets/chessground.base.css'
import 'chessground/assets/chessground.brown.css'
import 'chessground/assets/chessground.cburnett.css'
import './board.css'
import type { BoardColor, Uci } from '../../lib/training/types'
import {
  PROMOTION_PIECES,
  type PromotionPiece,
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
  const firstChoice = useRef<HTMLButtonElement>(null)
  const descriptionId = useId()
  const errorId = useId()
  const [typed, setTyped] = useState('')

  // Moves, the picker and the error belong to one position: a new `fen` or
  // `resetKey` makes them stale without an effect having to clear them.
  const key = `${resetKey ?? ''}|${fen}`
  const [stored, setLocal] = useState<Local>({ key })
  const local: Local = stored.key === key ? stored : { key }
  const { pending, promotion, error } = local

  // Nothing to play when the game is over or the FEN cannot be read.
  const dests = useMemo(() => legalDests(fen), [fen])
  const canMove = interactive && !pending && !promotion && dests.size > 0
  const shownFen = pending?.fen ?? (promotion ? promotionPreviewFen(fen, promotion.from, promotion.to) : fen)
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
    if (!canMove) return
    if (isPromotion(fen, from, to)) setLocal({ key, promotion: { from, to } })
    else commit(toUci(from, to))
  }

  // Chessground keeps the handler it was created with, so that one handler
  // looks up the newest `boardMoved` here.
  const moved = useRef(boardMoved)
  useEffect(() => {
    moved.current = boardMoved
  })

  // As text, so a parent that builds a new array on every render costs nothing.
  const arrowList = (arrows ?? []).map(({ uci, tone }) => `${uci}:${tone}`).join(' ')

  const config = useMemo<Config>(() => {
    const turn = sideToMove(shownFen)
    return {
      fen: shownFen,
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
  }, [shownFen, orientation, shownLastMove, canMove, dests, arrowList])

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
        events: { after: (from, to) => moved.current(from, to) },
      },
      premovable: { enabled: false },
      predroppable: { enabled: false },
      draggable: { enabled: true, showGhost: true },
      selectable: { enabled: true },
      // Arrows come from the `arrows` prop only, the user does not draw.
      drawable: { enabled: false, visible: true },
    })
    api.current = instance
    return () => {
      instance.destroy()
      if (api.current === instance) api.current = null
      element.replaceChildren()
    }
  }, [])

  // Declared after the effect above, so the instance exists when this runs.
  useEffect(() => {
    api.current?.set(config)
  }, [config])

  useEffect(() => {
    if (promotion) firstChoice.current?.focus()
  }, [promotion])

  function choosePromotion(piece: PromotionPiece) {
    if (promotion) commit(toUci(promotion.from, promotion.to, piece))
  }

  function cancelPromotion() {
    setLocal({ key })
  }

  function pickerKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    cancelPromotion()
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
          role="img"
          aria-label={label}
          aria-describedby={descriptionId}
        />
        {promotion && (
          <div className="board-promotion" role="group" aria-label="Promote pawn to" onKeyDown={pickerKeyDown}>
            {PROMOTION_PIECES.map((piece, index) => (
              <button
                key={piece}
                ref={index === 0 ? firstChoice : undefined}
                type="button"
                onClick={() => choosePromotion(piece)}
              >
                <span aria-hidden="true">{PROMOTION_GLYPHS[piece]} </span>
                {capitalise(pieceName(piece))}
              </button>
            ))}
            <button type="button" className="secondary" onClick={cancelPromotion}>
              Cancel
            </button>
          </div>
        )}
      </div>
      <div id={descriptionId} className="board-hidden">
        <p aria-live="polite">{describePosition(shownFen, shownLastMove, shownLastMoveSan)}</p>
        <p>{describePieces(shownFen)}</p>
      </div>
      {interactive && (
        <form className="board-move-form" onSubmit={submitTyped} noValidate>
          <label>
            Your move
            <input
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
