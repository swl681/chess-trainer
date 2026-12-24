import { act, fireEvent, render, screen } from '@testing-library/react'
import { Chess } from 'chess.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Engine } from '../../lib/analysis/types'
import { scandinavian } from '../../lib/training/drillFixtures'
import { buildDrills } from '../../lib/training/drills'
import { newCard } from '../../lib/training/scheduler'
import type { SessionItem } from '../../lib/training/session'
import type { DrillKind, FindBetterMoveDrill } from '../../lib/training/types'
import { ANSWER_GUARD_MS, DrillView } from './DrillView'

function item(kind: DrillKind, ply: number): SessionItem {
  const { game, analysis, mistakes } = scandinavian()
  const drill = buildDrills(game, analysis, mistakes).find((each) => each.kind === kind && each.ply === ply)
  if (!drill) throw new Error(`No ${kind} drill at ply ${ply}`)
  return { drill, game, card: newCard(drill, 0) }
}

function show(kind: DrillKind, ply: number, guardMs?: number, getEngine: () => Promise<Engine> = vi.fn()) {
  const onAnswer = vi.fn()
  render(
    <DrillView
      item={item(kind, ply)}
      number={1}
      total={2}
      getEngine={getEngine}
      onEngineFailed={vi.fn()}
      guardMs={guardMs}
      onAnswer={onAnswer}
      onNext={vi.fn()}
      onEnd={vi.fn()}
    />,
  )
  return onAnswer
}

function play(move: string) {
  fireEvent.change(screen.getByLabelText('Your move'), { target: { value: move } })
  fireEvent.click(screen.getByRole('button', { name: 'Play move' }))
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('ignores a tap on an answer button for 400 ms after the drill appears', () => {
  expect(ANSWER_GUARD_MS).toBe(400)
  const onAnswer = show('safe-or-blunder', 20)

  // The second tap of a double tap on the Next button of the drill before.
  vi.advanceTimersByTime(120)
  fireEvent.click(screen.getByRole('button', { name: 'Blunder' }))
  vi.advanceTimersByTime(279)
  fireEvent.click(screen.getByRole('button', { name: 'Safe' }))
  expect(onAnswer).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Safe' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()

  vi.advanceTimersByTime(1)
  fireEvent.click(screen.getByRole('button', { name: 'Blunder' }))
  expect(onAnswer.mock.calls).toEqual([[true]])
  expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument()
})

it('ignores a move on the board for 400 ms after the drill appears and takes it back', () => {
  const onAnswer = show('spot-threat', 24)

  vi.advanceTimersByTime(399)
  play('h6')
  expect(onAnswer).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
  // The board is back at the position and takes the real answer.
  expect(screen.getByText(/^Black to move\./, { selector: '.board-hidden p' })).toBeInTheDocument()

  vi.advanceTimersByTime(1)
  play('bxc4')
  expect(onAnswer.mock.calls).toEqual([[true]])
  expect(screen.getByText('Correct. bxc4 was the threat.')).toBeInTheDocument()
})

it('ignores an early move in a find the better move drill as well', async () => {
  const onAnswer = show('find-better-move', 20)

  vi.advanceTimersByTime(100)
  play('Bf4')
  await vi.advanceTimersByTimeAsync(0)
  expect(onAnswer).not.toHaveBeenCalled()
  expect(screen.queryByText(/That is the move you played/)).not.toBeInTheDocument()

  vi.advanceTimersByTime(300)
  play('O-O-O')
  await vi.advanceTimersByTimeAsync(0)
  expect(onAnswer.mock.calls).toEqual([[true]])
})

it('takes answers at once when the pause is switched off', () => {
  const onAnswer = show('safe-or-blunder', 14, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Safe' }))
  expect(onAnswer.mock.calls).toEqual([[true]])
})

it('keeps the answer buttons and Next in different places of one row', () => {
  show('safe-or-blunder', 20, 0)
  const row = screen.getByRole('group', { name: 'Is Bf4 safe?' })
  expect(row).toHaveClass('drill-actions')
  expect(Array.from(row.children, (child) => child.textContent)).toEqual(['Safe', 'Blunder'])

  fireEvent.click(screen.getByRole('button', { name: 'Safe' }))

  // The same row, now with Next alone, which the style sheet puts in the third place.
  expect(Array.from(row.children, (child) => child.textContent)).toEqual(['Next'])
  expect(screen.getByRole('button', { name: 'Next' })).toHaveClass('drill-next')
})

it('judges a wrong move in a mate in one drill without starting the engine', async () => {
  const base = item('find-better-move', 20)
  const drill: FindBetterMoveDrill = {
    id: 'find-better-move:g:0',
    kind: 'find-better-move',
    gameId: 'g',
    ply: 0,
    orientation: 'white',
    labels: ['missed-mate'],
    fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
    playedUci: 'a1a7',
    playedSan: 'Ra7',
    bestUci: 'a1a8',
  }
  const getEngine = vi.fn(() => Promise.reject(new Error('no engine')))
  const onAnswer = vi.fn()
  render(
    <DrillView
      item={{ ...base, drill, card: newCard(drill, 0) }}
      number={1}
      total={1}
      getEngine={getEngine}
      onEngineFailed={vi.fn()}
      guardMs={0}
      onAnswer={onAnswer}
      onNext={vi.fn()}
      onEnd={vi.fn()}
    />,
  )
  await act(async () => play('h3'))
  expect(getEngine).not.toHaveBeenCalled()
  expect(onAnswer.mock.calls).toEqual([[false]])
  expect(screen.getByText('That misses a mate in one. The best move was Ra8#.')).toBeInTheDocument()
  expect(screen.getByText('Ra8 is checkmate.')).toBeInTheDocument()
  // Nothing punishes h3 itself, so no reply is drawn or named.
  expect(screen.getByRole('status')).not.toHaveTextContent('Blue arrow')
  expect(screen.getByText(/^Arrow:/)).toHaveTextContent('Arrow: a1 to a8, the best move. Arrow: h2 to h3, your move.')
})

/** The paragraphs of the one status region of the drill. */
function feedback(): string[] {
  return Array.from(screen.getByRole('status').querySelectorAll('p'), (line) => line.textContent ?? '')
}

it('gives the reason with the verdict, in one status region, and draws the reply', async () => {
  show('find-better-move', 20, 0)
  // Also after the time in which the reason is worked out ahead.
  await act(async () => vi.advanceTimersByTimeAsync(5000))
  expect(feedback()).toEqual([])
  expect(document.querySelector('.drill-reason')).toBeNull()

  await act(async () => play('Bf4'))
  expect(feedback()).toEqual([
    'That is the move you played in the game. The best move was O-O-O.',
    'After Bf4, Qxf4 wins your bishop for free.',
    'Green arrow: the best move. Red arrow: yours. Blue arrow: the reply. You can still play the best move.',
  ])
  expect(screen.getByText(/^Arrow:/)).toHaveTextContent(
    'Arrow: e1 to c1, the best move. Arrow: d2 to f4, your move. Arrow: c7 to f4, the reply to your move.',
  )

  await act(async () => play('O-O-O'))
  expect(feedback()).toEqual(['Correct.', 'After your game move Bf4, Qxf4 wins your bishop for free.'])
})

it('says that a piece was not saved, and what would have saved it', async () => {
  show('find-better-move', 24, 0)
  await act(async () => play('a3'))
  const lines = feedback()
  expect(lines[1]).toBe('a3 does not save your bishop on c4: bxc4 wins it, and taking back does not help. Bb3 gets the bishop out of danger.')
})

it('says what the threat does, after the answer only', () => {
  show('spot-threat', 24, 0)
  expect(feedback()).toEqual([])
  play('h6')
  expect(feedback().slice(0, 2)).toEqual([
    'Not quite. The threat was bxc4.',
    'bxc4 wins your bishop, and taking back does not help.',
  ])
})

it('says why a move was a blunder or safe, after the answer only', () => {
  show('safe-or-blunder', 20, 0)
  expect(feedback()).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Safe' }))
  expect(feedback().slice(0, 2)).toEqual([
    'Not safe. It loses to Qxf4.',
    'After Bf4, Qxf4 wins your bishop for free.',
  ])
})

it('says why a safe move was safe', () => {
  show('safe-or-blunder', 14, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Safe' }))
  expect(feedback()[1]).toBe('After h3 your opponent has no mate in one and no capture that wins anything.')
})

it('has the reason ready before the answer, and shows nothing of it', async () => {
  const works = vi.spyOn(Chess.prototype, 'moves')
  show('safe-or-blunder', 20, 0)
  works.mockClear()
  await act(async () => vi.advanceTimersByTimeAsync(5000))
  expect(works).toHaveBeenCalled()
  expect(feedback()).toEqual([])
  works.mockRestore()
})

it('explains a move that the engine refused, and works on it while the engine searches', async () => {
  let answer: (evaluation: { cp: number }) => void = () => {}
  const evaluate = vi.fn(() => new Promise<{ cp: number }>((resolve) => (answer = resolve)))
  show('find-better-move', 20, 0, async () => ({ evaluate, dispose: vi.fn() }))
  await act(async () => play('Bh6'))
  expect(feedback()).toEqual(['Checking your move...'])
  const works = vi.spyOn(Chess.prototype, 'moves')
  await act(async () => vi.advanceTimersByTimeAsync(100))
  expect(works).toHaveBeenCalled()
  works.mockRestore()
  expect(feedback()).toEqual(['Checking your move...'])

  await act(async () => answer({ cp: -300 }))
  await act(async () => answer({ cp: 20 }))
  expect(feedback().slice(0, 2)).toEqual([
    'Not quite. The best move was O-O-O.',
    'After Bh6, gxh6 wins your bishop for free.',
  ])
})
