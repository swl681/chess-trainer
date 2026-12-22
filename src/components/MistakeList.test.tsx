import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { MistakePatterns, StoredMistake } from '../lib/store'
import { MistakeList } from './MistakeList'

const COUNTS = { blunder: 3, mistake: 2, inaccuracy: 1 }

function tally(name: string): (string | null)[] {
  return within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)
}

it('counts mistakes per type, most frequent first, with "Other" last and zeros hidden', () => {
  const patterns: MistakePatterns = {
    labels: { 'missed-fork': 1, 'hung-piece': 7, 'missed-capture': 3, 'missed-threat': 3, 'missed-pin': 0 },
    unlabelled: 9,
    phases: { opening: 4, middlegame: 12, endgame: 0 },
  }
  render(<MistakeList mistakes={[]} counts={COUNTS} patterns={patterns} analysed={5} />)

  expect(screen.getByRole('heading', { name: 'What goes wrong most' })).toBeInTheDocument()
  expect(tally('Mistakes by type, most frequent first')).toEqual([
    'Hung piece 7',
    'Missed capture 3',
    'Missed threat 3',
    'Missed fork 1',
    'Other 9',
  ])
  expect(tally('Mistakes by game phase')).toEqual(['Opening 4', 'Middlegame 12'])
})

it('names every label in plain words', () => {
  const patterns: MistakePatterns = {
    labels: {
      'hung-piece': 9,
      'missed-capture': 8,
      'missed-threat': 7,
      'missed-mate': 6,
      'allowed-mate': 5,
      'missed-fork': 4,
      'missed-pin': 3,
      'missed-skewer': 2,
      'missed-discovered-attack': 1,
    },
    unlabelled: 0,
    phases: { opening: 0, middlegame: 0, endgame: 0 },
  }
  render(<MistakeList mistakes={[]} counts={COUNTS} patterns={patterns} analysed={5} />)

  expect(tally('Mistakes by type, most frequent first')).toEqual([
    'Hung piece 9',
    'Missed capture 8',
    'Missed threat 7',
    'Missed mate 6',
    'Allowed mate 5',
    'Missed fork 4',
    'Missed pin 3',
    'Missed skewer 2',
    'Missed discovered attack 1',
  ])
  // No mistake has a phase yet, so that list is left out.
  expect(screen.queryByRole('list', { name: 'Mistakes by game phase' })).not.toBeInTheDocument()
})

it('shows no summary when there are no mistakes', () => {
  const patterns: MistakePatterns = { labels: {}, unlabelled: 0, phases: { opening: 0, middlegame: 0, endgame: 0 } }
  render(
    <MistakeList mistakes={[]} counts={{ blunder: 0, mistake: 0, inaccuracy: 0 }} patterns={patterns} analysed={2} />,
  )

  expect(screen.getByText('No mistakes found in the games analysed so far.')).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'What goes wrong most' })).not.toBeInTheDocument()
})

function stored(ply: number, labels: string[], phase?: StoredMistake['phase']): StoredMistake {
  const mistake: StoredMistake = {
    id: `g:${ply}`,
    gameId: 'g',
    playedAt: 0,
    ply,
    color: ply % 2 === 0 ? 'w' : 'b',
    san: 'Nf3',
    uci: 'g1f3',
    fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    fenAfter: 'after',
    evalBefore: { cp: 0 },
    evalAfter: { cp: -300 },
    winChanceLoss: 0.3,
    severity: 'blunder',
    missedMate: false,
    allowedMate: false,
    labels: labels as StoredMistake['labels'],
  }
  if (phase) mistake.phase = phase
  return mistake
}

const NO_PATTERNS: MistakePatterns = {
  labels: { 'hung-piece': 2 },
  unlabelled: 2,
  phases: { opening: 4, middlegame: 0, endgame: 0 },
}

function types(): (string | null)[] {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.children[2].textContent)
}

it('never shows a label this version does not know as it is stored', () => {
  const mistakes = [
    stored(0, ['missed-zwischenzug'], 'opening'),
    stored(2, ['missed-zwischenzug', 'hung-piece'], 'opening'),
    stored(4, [], 'opening'),
    stored(6, ['hung-piece', 'missed-pin'], 'opening'),
  ]
  render(<MistakeList mistakes={mistakes} counts={COUNTS} patterns={NO_PATTERNS} analysed={1} />)

  expect(types()).toEqual(['Other', 'Hung piece', 'Other', 'Hung piece, Missed pin'])
  expect(screen.queryByText(/zwischenzug/)).not.toBeInTheDocument()
  expect(tally('Mistakes by type, most frequent first')).toEqual(['Hung piece 2', 'Other 2'])
})

it('keeps list semantics on the unstyled lists', () => {
  render(<MistakeList mistakes={[]} counts={COUNTS} patterns={NO_PATTERNS} analysed={1} />)
  expect(screen.getByRole('list', { name: 'Mistakes by type, most frequent first' })).toHaveAttribute('role', 'list')
  expect(screen.getByRole('list', { name: 'Mistakes by game phase' })).toHaveAttribute('role', 'list')
})

it('shows a status line instead of the type summary while types are being worked out', () => {
  const mistakes = [stored(0, []), stored(2, ['hung-piece'], 'opening')]
  const view = render(
    <MistakeList mistakes={mistakes} counts={COUNTS} patterns={NO_PATTERNS} analysed={1} typesPending />,
  )

  expect(screen.getByRole('status')).toHaveTextContent(/^Working out mistake types…$/)
  expect(screen.queryByRole('list', { name: 'Mistakes by type, most frequent first' })).not.toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Mistakes by game phase' })).not.toBeInTheDocument()
  // A mistake without a type is not called "Other" yet.
  expect(types()).toEqual(['Not worked out yet', 'Hung piece'])
  expect(screen.queryByText('Other')).not.toBeInTheDocument()

  view.rerender(<MistakeList mistakes={mistakes} counts={COUNTS} patterns={NO_PATTERNS} analysed={1} />)
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  expect(tally('Mistakes by type, most frequent first')).toEqual(['Hung piece 2', 'Other 2'])
  expect(types()).toEqual(['Other', 'Hung piece'])
})
