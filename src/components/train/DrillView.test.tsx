import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

function show(kind: DrillKind, ply: number, guardMs?: number) {
  const onAnswer = vi.fn()
  render(
    <DrillView
      item={item(kind, ply)}
      number={1}
      total={2}
      getEngine={vi.fn()}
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
})
