import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { Api } from 'chessground/api'
import type { Config } from 'chessground/config'
import { StrictMode, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { Board } from './Board'

/** Every chessground instance the component made, with spies on what it was told. */
const boards = vi.hoisted(() => [] as { element: HTMLElement; config: Config; api: Api }[])

// The real chessground, wrapped so the tests can see its configuration and
// stand in for the pointer, which needs a layout that jsdom does not have.
vi.mock('chessground', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chessground')>()
  return {
    ...actual,
    Chessground: (element: HTMLElement, config: Config) => {
      const api = actual.Chessground(element, config)
      vi.spyOn(api, 'set')
      vi.spyOn(api, 'destroy')
      boards.push({ element, config, api })
      return api
    },
  }
})

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1'
const CASTLING = 'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 0 1'
const EN_PASSANT = 'rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3'
const PROMOTION = '5n2/4P1k1/8/8/8/8/6K1/8 w - - 0 1'
const IN_CHECK = 'rnb1kbnr/pppp1ppp/8/4p3/5P1q/5N2/PPPPP1PP/RNBQKB1R w KQkq - 0 1'

beforeEach(() => {
  boards.length = 0
})

/** The live chessground instance. */
function board() {
  return boards.at(-1)!
}

/** What chessground was last told with `set`. */
function lastSet(): Config {
  return vi.mocked(board().api.set).mock.lastCall![0]
}

/** The piece chessground shows on a square, for example "white pawn". */
function pieceOn(square: string): string | undefined {
  const piece = board().api.state.pieces.get(square as never)
  return piece && `${piece.color} ${piece.role}`
}

/** Stands in for a tap-tap or a drag: chessground moves the piece and tells the component. */
function pointerMove(from: string, to: string) {
  const { api, config } = board()
  act(() => {
    api.move(from as never, to as never)
    config.movable!.events!.after!(from as never, to as never, { premove: false })
  })
}

function typeMove(text: string) {
  fireEvent.change(screen.getByLabelText('Your move'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Play move' }))
}

it('shows the position with a name and a description', () => {
  render(<Board fen={EN_PASSANT} orientation="black" lastMove="e2e4" lastMoveSan="e4" label="Puzzle board" />)

  const image = screen.getByRole('img', { name: 'Puzzle board' })
  expect(image).toHaveAccessibleDescription(/^Last move: e4\. Black to move\. White: king e1, .* pawns a7, b7, c7, d4, /)
  expect(image.querySelectorAll('cg-board piece')).toHaveLength(32)
  expect(image).toHaveClass('cg-wrap', 'orientation-black')
  expect(pieceOn('d4')).toBe('black pawn')
  expect(lastSet()).toMatchObject({ fen: EN_PASSANT, orientation: 'black', turnColor: 'black', lastMove: ['e2', 'e4'] })
})

it('names the board "Chess board" by default', () => {
  render(<Board fen={START} orientation="white" />)
  expect(screen.getByRole('img', { name: 'Chess board' })).toHaveAccessibleDescription(/^White to move\. /)
})

it('is view-only unless interactive', () => {
  const onMove = vi.fn()
  render(<Board fen={START} orientation="white" onMove={onMove} />)

  expect(lastSet().movable).toEqual({ color: undefined, dests: new Map() })
  expect(board().api.state.movable.color).toBeUndefined()
  expect(screen.getByRole('img').parentElement).toHaveClass('board-fixed')
  expect(screen.queryByLabelText('Your move')).not.toBeInTheDocument()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  // Even a move chessground should never report is not passed on.
  board().config.movable!.events!.after!('e2', 'e4', { premove: false })
  expect(onMove).not.toHaveBeenCalled()
})

it('lets only the side to move make legal moves', () => {
  render(<Board fen={START} orientation="white" interactive />)

  const { state } = board().api
  expect(state.movable.free).toBe(false)
  expect(state.movable.color).toBe('white')
  expect(state.movable.dests?.size).toBe(10)
  expect(state.movable.dests?.get('e2')?.toSorted()).toEqual(['e3', 'e4'])
  expect(state.premovable.enabled).toBe(false)
  expect(state.drawable.enabled).toBe(false)
  expect(screen.getByRole('img').parentElement).not.toHaveClass('board-fixed')
})

it('reports a move and shows it as made until the parent answers', () => {
  const onMove = vi.fn()
  const { rerender } = render(<Board fen={START} orientation="white" interactive onMove={onMove} resetKey={0} />)
  pointerMove('e2', 'e4')

  expect(onMove).toHaveBeenCalledExactlyOnceWith('e2e4')
  expect(lastSet()).toMatchObject({ fen: AFTER_E4, lastMove: ['e2', 'e4'], turnColor: 'black' })
  expect(pieceOn('e4')).toBe('white pawn')
  expect(pieceOn('e2')).toBeUndefined()
  // No second move, by pointer or by text, while the parent decides.
  expect(board().api.state.movable.color).toBeUndefined()
  expect(screen.getByRole('button', { name: 'Play move' })).toBeDisabled()
  expect(screen.getByRole('img')).toHaveAccessibleDescription(/^Last move: e4\. Black to move\. /)

  // The same props again change nothing.
  rerender(<Board fen={START} orientation="white" interactive onMove={onMove} resetKey={0} />)
  expect(pieceOn('e4')).toBe('white pawn')

  // The parent keeps the position and asks for it back.
  rerender(<Board fen={START} orientation="white" interactive onMove={onMove} resetKey={1} />)
  expect(pieceOn('e2')).toBe('white pawn')
  expect(pieceOn('e4')).toBeUndefined()
  expect(board().api.state.movable.color).toBe('white')
  expect(screen.getByRole('button', { name: 'Play move' })).toBeEnabled()
  expect(onMove).toHaveBeenCalledTimes(1)
  expect(boards).toHaveLength(1)
})

it('follows the parent to the next position', () => {
  const onMove = vi.fn()
  const { rerender } = render(<Board fen={START} orientation="white" interactive onMove={onMove} />)
  pointerMove('e2', 'e4')
  rerender(<Board fen={AFTER_E4} orientation="white" interactive onMove={onMove} lastMove="e2e4" />)

  expect(board().api.state.movable.color).toBe('black')
  expect(board().api.state.movable.dests?.get('e7')?.toSorted()).toEqual(['e5', 'e6'])
  pointerMove('e7', 'e5')
  expect(onMove.mock.calls).toEqual([['e2e4'], ['e7e5']])
  // One instance, updated with `set`, never made again.
  expect(boards).toHaveLength(1)
  expect(board().api.destroy).not.toHaveBeenCalled()
})

it('reports castling as the move of the king and moves the rook', () => {
  const onMove = vi.fn()
  render(<Board fen={CASTLING} orientation="white" interactive onMove={onMove} />)
  expect(board().api.state.movable.dests?.get('e1')).toContain('g1')
  pointerMove('e1', 'g1')

  expect(onMove).toHaveBeenCalledExactlyOnceWith('e1g1')
  expect(pieceOn('g1')).toBe('white king')
  expect(pieceOn('f1')).toBe('white rook')
  expect(pieceOn('h1')).toBeUndefined()
})

it('removes the pawn taken en passant', () => {
  const onMove = vi.fn()
  render(<Board fen={EN_PASSANT} orientation="black" interactive onMove={onMove} />)
  pointerMove('d4', 'e3')

  expect(onMove).toHaveBeenCalledExactlyOnceWith('d4e3')
  expect(pieceOn('e3')).toBe('black pawn')
  expect(pieceOn('e4')).toBeUndefined()
})

it('asks for the promotion piece before reporting the move', () => {
  const onMove = vi.fn()
  render(<Board fen={PROMOTION} orientation="white" interactive onMove={onMove} />)
  pointerMove('e7', 'f8')

  const picker = within(screen.getByRole('dialog', { name: 'Promote pawn to' }))
  expect(picker.getAllByRole('button').map((button) => button.textContent)).toEqual([
    '♛ Queen',
    '♜ Rook',
    '♝ Bishop',
    '♞ Knight',
    'Cancel',
  ])
  expect(picker.getByRole('button', { name: 'Queen' })).toHaveFocus()
  expect(onMove).not.toHaveBeenCalled()
  // The pawn waits on its target square, and nothing else may move.
  expect(pieceOn('f8')).toBe('white pawn')
  expect(pieceOn('e7')).toBeUndefined()
  expect(board().api.state.movable.color).toBeUndefined()

  fireEvent.click(picker.getByRole('button', { name: 'Knight' }))
  expect(onMove).toHaveBeenCalledExactlyOnceWith('e7f8n')
  expect(pieceOn('f8')).toBe('white knight')
  expect(screen.queryByRole('dialog', { name: 'Promote pawn to' })).not.toBeInTheDocument()
  expect(screen.getByRole('img')).toHaveAccessibleDescription(/^Last move: exf8=N\. The game is drawn\. /)
})

it.each(['the Cancel button', 'the Escape key'])('returns the pawn when the promotion is cancelled with %s', (how) => {
  const onMove = vi.fn()
  render(<Board fen={PROMOTION} orientation="white" interactive onMove={onMove} />)
  pointerMove('e7', 'e8')
  const picker = screen.getByRole('dialog', { name: 'Promote pawn to' })
  expect(pieceOn('e8')).toBe('white pawn')

  if (how === 'the Cancel button') fireEvent.click(within(picker).getByRole('button', { name: 'Cancel' }))
  else fireEvent.keyDown(within(picker).getByRole('button', { name: 'Queen' }), { key: 'Escape' })

  expect(screen.queryByRole('dialog', { name: 'Promote pawn to' })).not.toBeInTheDocument()
  expect(onMove).not.toHaveBeenCalled()
  expect(pieceOn('e7')).toBe('white pawn')
  expect(pieceOn('e8')).toBeUndefined()
  expect(board().api.state.movable.color).toBe('white')

  // The pawn can try again.
  pointerMove('e7', 'e8')
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Promote pawn to' })).getByRole('button', { name: 'Queen' }))
  expect(onMove).toHaveBeenCalledExactlyOnceWith('e7e8q')
})

it('plays a typed move in SAN or UCI', () => {
  const onMove = vi.fn()
  const { rerender } = render(<Board fen={START} orientation="white" interactive onMove={onMove} />)
  typeMove('Nf3')

  expect(onMove).toHaveBeenCalledExactlyOnceWith('g1f3')
  expect(pieceOn('f3')).toBe('white knight')
  expect(screen.getByLabelText('Your move')).toHaveValue('')

  const next = 'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1'
  rerender(<Board fen={next} orientation="white" interactive onMove={onMove} />)
  typeMove('e7e5')
  expect(onMove).toHaveBeenLastCalledWith('e7e5')
  expect(pieceOn('e5')).toBe('black pawn')
})

it('plays a typed promotion without the picker', () => {
  const onMove = vi.fn()
  render(<Board fen={PROMOTION} orientation="white" interactive onMove={onMove} />)
  typeMove('e8=R')

  expect(onMove).toHaveBeenCalledExactlyOnceWith('e7e8r')
  expect(screen.queryByRole('dialog', { name: 'Promote pawn to' })).not.toBeInTheDocument()
  expect(pieceOn('e8')).toBe('white rook')
})

it('shows an error for an illegal typed move and clears it on the next position', () => {
  const onMove = vi.fn()
  const { rerender } = render(<Board fen={IN_CHECK} orientation="white" interactive onMove={onMove} />)
  typeMove('e4')

  expect(screen.getByRole('alert')).toHaveTextContent('e4 is not a legal move here.')
  const input = screen.getByLabelText('Your move')
  expect(input).toBeInvalid()
  expect(input).toHaveAccessibleDescription('e4 is not a legal move here.')
  expect(input).toHaveValue('e4')
  expect(onMove).not.toHaveBeenCalled()
  expect(pieceOn('e2')).toBe('white pawn')

  typeMove('')
  expect(screen.getByRole('alert')).toHaveTextContent('Type a move, for example Nf3 or g1f3.')

  typeMove('g3')
  expect(onMove).toHaveBeenCalledExactlyOnceWith('g2g3')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  typeMove('Ke2')
  rerender(<Board fen={START} orientation="white" interactive onMove={onMove} />)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByLabelText('Your move')).toBeValid()
})

it('highlights check and takes no move when the game is over', () => {
  const { rerender } = render(<Board fen={IN_CHECK} orientation="white" interactive />)
  expect(lastSet().check).toBe('white')
  expect(board().api.state.check).toBe('e1')

  rerender(<Board fen={START} orientation="white" interactive />)
  expect(lastSet().check).toBe(false)
  expect(board().api.state.check).toBeUndefined()

  const mate = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'
  rerender(<Board fen={mate} orientation="white" interactive lastMove="d8h4" />)
  expect(board().api.state.check).toBe('e1')
  expect(board().api.state.movable.color).toBeUndefined()
  expect(screen.getByRole('button', { name: 'Play move' })).toBeDisabled()
  expect(screen.getByRole('img')).toHaveAccessibleDescription(/^Last move: queen d8 to h4\. Checkmate\. White has lost\. /)
})

it('draws the arrows and replaces them when they change', () => {
  const { rerender } = render(
    <Board
      fen={START}
      orientation="white"
      arrows={[
        { uci: 'e2e4', tone: 'good' },
        { uci: 'g1h3', tone: 'bad' },
        { uci: 'e7e8q', tone: 'neutral' },
      ]}
    />,
  )
  expect(board().api.state.drawable.autoShapes).toEqual([
    { orig: 'e2', dest: 'e4', brush: 'green' },
    { orig: 'g1', dest: 'h3', brush: 'red' },
    { orig: 'e7', dest: 'e8', brush: 'blue' },
  ])

  // An equal list in a new array is not sent to chessground again.
  const sets = vi.mocked(board().api.set).mock.calls.length
  rerender(<Board fen={START} orientation="white" arrows={[{ uci: 'd2d4', tone: 'good' }]} />)
  rerender(<Board fen={START} orientation="white" arrows={[{ uci: 'd2d4', tone: 'good' }]} />)
  expect(board().api.state.drawable.autoShapes).toEqual([{ orig: 'd2', dest: 'd4', brush: 'green' }])
  expect(vi.mocked(board().api.set).mock.calls).toHaveLength(sets + 1)

  rerender(<Board fen={START} orientation="white" />)
  expect(board().api.state.drawable.autoShapes).toEqual([])
})

it('turns the board and switches between showing and playing without a new instance', () => {
  const { rerender } = render(<Board fen={START} orientation="white" />)
  rerender(<Board fen={START} orientation="black" interactive />)

  expect(board().api.state.orientation).toBe('black')
  expect(board().api.state.movable.color).toBe('white')
  expect(screen.getByLabelText('Your move')).toBeInTheDocument()
  expect(boards).toHaveLength(1)
})

it('destroys chessground and its listeners on unmount', () => {
  const added = vi.spyOn(document, 'addEventListener')
  const removed = vi.spyOn(document, 'removeEventListener')
  const { unmount, container } = render(<Board fen={START} orientation="white" interactive />)
  const { api, element } = board()
  const listeners = added.mock.calls.map(([type, listener]) => [type, listener])
  expect(listeners.map(([type]) => type)).toEqual(expect.arrayContaining(['mousemove', 'touchmove', 'mouseup', 'touchend']))

  unmount()
  expect(api.destroy).toHaveBeenCalledTimes(1)
  expect(api.state.dom.destroyed).toBe(true)
  expect(removed.mock.calls.map(([type, listener]) => [type, listener])).toEqual(listeners)
  expect(element).toBeEmptyDOMElement()
  expect(container).toBeEmptyDOMElement()
})

it('survives the double mount of StrictMode with one live instance', () => {
  const added = vi.spyOn(document, 'addEventListener')
  const removed = vi.spyOn(document, 'removeEventListener')
  const onMove = vi.fn()
  const { unmount } = render(
    <StrictMode>
      <Board fen={START} orientation="white" interactive onMove={onMove} />
    </StrictMode>,
  )

  expect(boards).toHaveLength(2)
  expect(boards[0].api.destroy).toHaveBeenCalledTimes(1)
  expect(boards[1].api.destroy).not.toHaveBeenCalled()
  // The second instance has the position and takes the moves.
  expect(screen.getByRole('img').querySelectorAll('cg-container')).toHaveLength(1)
  expect(screen.getByRole('img').querySelectorAll('cg-board piece')).toHaveLength(32)
  expect(boards[1].api.state.movable.color).toBe('white')
  pointerMove('g1', 'f3')
  expect(onMove).toHaveBeenCalledExactlyOnceWith('g1f3')

  unmount()
  expect(boards[1].api.destroy).toHaveBeenCalledTimes(1)
  expect(removed.mock.calls).toHaveLength(added.mock.calls.length)
})

it('goes back to the position when the parent changes resetKey inside onMove', () => {
  const onMove = vi.fn()
  function TryAgain() {
    const [resetKey, setResetKey] = useState(0)
    return (
      <Board
        fen={START}
        orientation="white"
        interactive
        resetKey={resetKey}
        onMove={(uci) => {
          onMove(uci)
          setResetKey((count) => count + 1)
        }}
      />
    )
  }
  render(<TryAgain />)
  pointerMove('e2', 'e4')

  expect(onMove).toHaveBeenCalledExactlyOnceWith('e2e4')
  expect(pieceOn('e2')).toBe('white pawn')
  expect(pieceOn('e4')).toBeUndefined()
  // Chessground is told the legal moves again, so the next move works.
  expect(board().api.state.movable.color).toBe('white')
  expect(board().api.state.turnColor).toBe('white')
  expect(board().api.state.movable.dests?.get('e2')?.toSorted()).toEqual(['e3', 'e4'])
  pointerMove('d2', 'd4')
  expect(onMove.mock.calls).toEqual([['e2e4'], ['d2d4']])
  expect(pieceOn('d2')).toBe('white pawn')
  expect(board().api.state.movable.dests?.size).toBe(10)
})

it('forgets where the board was on the page before chessground reads a pointer', () => {
  const { unmount } = render(<Board fen={START} orientation="white" interactive />)
  const { api, element } = board()
  const clear = vi.spyOn(api.state.dom.bounds, 'clear')

  fireEvent.mouseDown(element.querySelector('cg-board')!)
  expect(clear).toHaveBeenCalledTimes(1)
  fireEvent.touchStart(element.querySelector('cg-board')!)
  expect(clear).toHaveBeenCalledTimes(2)

  unmount()
  fireEvent.mouseDown(element)
  fireEvent.touchStart(element)
  expect(clear).toHaveBeenCalledTimes(2)
})

it('describes the real position and keeps the check highlight while the picker is open', () => {
  // The queen on f8 gives check, and the pawn can take it and promote.
  const fen = '5q2/4P3/8/8/8/k7/8/5K2 w - - 0 1'
  render(<Board fen={fen} orientation="white" interactive />)
  expect(board().api.state.check).toBe('f1')
  pointerMove('e7', 'f8')

  expect(screen.getByRole('dialog', { name: 'Promote pawn to' })).toBeInTheDocument()
  expect(pieceOn('f8')).toBe('white pawn')
  expect(board().api.state.check).toBe('f1')
  expect(screen.getByRole('img', { hidden: true })).toHaveAccessibleDescription(
    'White is in check and to move. White: king f1, pawn e7. Black: king a3, queen f8.',
  )
})

it('keeps the keyboard inside the promotion picker and gives the focus back', () => {
  render(<Board fen={PROMOTION} orientation="white" interactive />)
  const input = screen.getByLabelText('Your move')
  input.focus()
  pointerMove('e7', 'e8')

  const dialog = screen.getByRole('dialog', { name: 'Promote pawn to' })
  expect(dialog).toHaveAttribute('aria-modal', 'true')
  const queen = within(dialog).getByRole('button', { name: 'Queen' })
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
  expect(queen).toHaveFocus()

  // Tab goes round and never leaves the picker.
  cancel.focus()
  expect(fireEvent.keyDown(cancel, { key: 'Tab' })).toBe(false)
  expect(queen).toHaveFocus()
  expect(fireEvent.keyDown(queen, { key: 'Tab', shiftKey: true })).toBe(false)
  expect(cancel).toHaveFocus()
  expect(fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true })).toBe(false)
  expect(within(dialog).getByRole('button', { name: 'Knight' })).toHaveFocus()

  fireEvent.keyDown(cancel, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(input).toHaveFocus()
})

it('sends the focus to the move input after a choice by keyboard and to the board after one by pointer', () => {
  const { rerender } = render(<Board fen={PROMOTION} orientation="white" interactive resetKey={0} />)
  pointerMove('e7', 'e8')
  // A click that comes from Enter or Space has no click count.
  fireEvent.click(screen.getByRole('button', { name: 'Queen' }), { detail: 0 })
  expect(screen.getByLabelText('Your move')).toHaveFocus()

  screen.getByLabelText<HTMLInputElement>('Your move').blur()
  rerender(<Board fen={PROMOTION} orientation="white" interactive resetKey={1} />)
  pointerMove('e7', 'e8')
  fireEvent.click(screen.getByRole('button', { name: 'Rook' }), { detail: 1 })
  expect(screen.getByRole('img')).toHaveFocus()
  expect(document.activeElement).not.toBe(document.body)
})

it('closes the promotion picker when the board stops taking moves', () => {
  const onMove = vi.fn()
  const { rerender } = render(<Board fen={PROMOTION} orientation="white" interactive onMove={onMove} />)
  pointerMove('e7', 'e8')
  expect(screen.getByRole('dialog')).toBeInTheDocument()

  rerender(<Board fen={PROMOTION} orientation="white" onMove={onMove} />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(pieceOn('e7')).toBe('white pawn')
  expect(pieceOn('e8')).toBeUndefined()
  expect(onMove).not.toHaveBeenCalled()

  // Taking moves again starts from the position, not from the old picker.
  rerender(<Board fen={PROMOTION} orientation="white" interactive onMove={onMove} />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(board().api.state.movable.color).toBe('white')
})

it('clears the typed text when the position changes', () => {
  const { rerender } = render(<Board fen={START} orientation="white" interactive resetKey={0} />)
  fireEvent.change(screen.getByLabelText('Your move'), { target: { value: 'Nf' } })

  // A reset of the same position keeps what was typed.
  rerender(<Board fen={START} orientation="white" interactive resetKey={1} />)
  expect(screen.getByLabelText('Your move')).toHaveValue('Nf')
  rerender(<Board fen={AFTER_E4} orientation="white" interactive resetKey={1} />)
  expect(screen.getByLabelText('Your move')).toHaveValue('')
})

it('plays moves typed the way a phone keyboard gives them', () => {
  const onMove = vi.fn()
  render(<Board fen={PROMOTION} orientation="white" interactive onMove={onMove} />)
  typeMove('e8')
  expect(screen.getByRole('alert')).toHaveTextContent('Add the piece to promote to, for example e8=Q.')
  typeMove('e7e8k')
  expect(screen.getByRole('alert')).toHaveTextContent('e7e8k is not a legal move here.')
  expect(onMove).not.toHaveBeenCalled()
  typeMove('e8q')
  expect(onMove).toHaveBeenCalledExactlyOnceWith('e7e8q')
})

it('drops the selected square when the position changes', () => {
  const { rerender } = render(<Board fen={START} orientation="white" interactive resetKey={0} />)
  act(() => board().api.selectSquare('g1'))
  expect(board().api.state.selected).toBe('g1')

  // The same position drawn again keeps the selection.
  rerender(<Board fen={START} orientation="white" interactive resetKey={0} label="Again" />)
  expect(board().api.state.selected).toBe('g1')

  rerender(<Board fen={AFTER_E4} orientation="white" interactive resetKey={0} />)
  expect(board().api.state.selected).toBeUndefined()

  act(() => board().api.selectSquare('g8'))
  rerender(<Board fen={AFTER_E4} orientation="white" interactive resetKey={1} />)
  expect(board().api.state.selected).toBeUndefined()
})

it('puts the arrows in the description', () => {
  const { rerender } = render(
    <Board
      fen={START}
      orientation="white"
      arrows={[
        { uci: 'e2e4', tone: 'good', label: 'best move' },
        { uci: 'g1h3', tone: 'bad' },
      ]}
    />,
  )
  expect(screen.getByRole('img')).toHaveAccessibleDescription(
    /pawns a7, b7, c7, d7, e7, f7, g7 and h7\. Arrow: e2 to e4, best move\. Arrow: g1 to h3, bad move\.$/,
  )
  // The label is not part of what chessground draws.
  expect(board().api.state.drawable.autoShapes).toEqual([
    { orig: 'e2', dest: 'e4', brush: 'green' },
    { orig: 'g1', dest: 'h3', brush: 'red' },
  ])

  rerender(<Board fen={START} orientation="white" />)
  expect(screen.getByRole('img')).toHaveAccessibleDescription(/and h7\.$/)
})

/** A stand-in for ResizeObserver that the test fires by hand. */
function stubSizeWatch() {
  const watches: { callback: ResizeObserverCallback; observed: Element[]; disconnected: boolean }[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private watch: (typeof watches)[number]
      constructor(callback: ResizeObserverCallback) {
        this.watch = { callback, observed: [], disconnected: false }
        watches.push(this.watch)
      }
      observe(element: Element) {
        this.watch.observed.push(element)
      }
      unobserve() {}
      disconnect() {
        this.watch.disconnected = true
      }
    },
  )
  const resize = (watch: (typeof watches)[number], width: number) =>
    watch.callback([{ contentRect: { width, height: width } } as ResizeObserverEntry], {} as ResizeObserver)
  return { watches, resize }
}

it('draws everything again when the board gets a size after it had none', () => {
  const { watches, resize } = stubSizeWatch()
  try {
    // In jsdom nothing has a size, which is what a hidden board looks like.
    const view = render(<Board fen={START} orientation="white" arrows={[{ uci: 'e2e4', tone: 'good' }]} />)
    const { api, element } = boards[boards.length - 1]
    // Chessground watches its element too. The board's own watch is the one made last.
    const watch = watches[watches.length - 1]
    expect(watch.observed).toEqual([element])
    // What the board does on its own account when it gets a size again.
    const placeForgotten = vi.spyOn(api.state.dom.bounds, 'clear')
    const arrowsDrawn = () => api.state.drawable.autoShapes.length

    // Still hidden: the arrow is held back.
    act(() => resize(watch, 0))
    expect(placeForgotten).not.toHaveBeenCalled()
    expect(arrowsDrawn()).toBe(0)
    // Shown: everything is drawn for the real size, and the arrow is there.
    act(() => resize(watch, 320))
    expect(placeForgotten).toHaveBeenCalledTimes(1)
    expect(arrowsDrawn()).toBe(1)
    // An ordinary change of size is left to chessground.
    act(() => resize(watch, 400))
    expect(placeForgotten).toHaveBeenCalledTimes(1)
    expect(arrowsDrawn()).toBe(1)
    // Hidden and shown once more.
    act(() => resize(watch, 0))
    expect(arrowsDrawn()).toBe(0)
    act(() => resize(watch, 400))
    expect(placeForgotten).toHaveBeenCalledTimes(2)
    expect(arrowsDrawn()).toBe(1)

    view.unmount()
    expect(watch.disconnected).toBe(true)
    // A late report after the board is gone does nothing.
    resize(watch, 0)
    resize(watch, 400)
    expect(placeForgotten).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps one size watch under StrictMode and lets the first one go', () => {
  const { watches } = stubSizeWatch()
  try {
    const view = render(
      <StrictMode>
        <Board fen={START} orientation="white" />
      </StrictMode>,
    )
    // StrictMode makes two boards. Each time chessground makes a watch of its
    // own first and the board makes its watch after it.
    expect(watches).toHaveLength(4)
    const [, first, , second] = watches
    expect(first.disconnected).toBe(true)
    expect(second.disconnected).toBe(false)
    view.unmount()
    expect(second.disconnected).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})
