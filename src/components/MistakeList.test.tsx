import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { MISTAKE_LABELS } from '../lib/analysis/mistakeDetails'
import { MISTAKE_LABEL_NAMES } from '../lib/stats/labels'
import type { StoredMistake } from '../lib/store'
import { MistakeList } from './MistakeList'

const COUNTS = { blunder: 3, mistake: 2, inaccuracy: 1 }

const noop = () => {}

it('shows the counts by severity and leaves the tallies by type to the Progress screen', () => {
  const shown: string[] = []
  render(<MistakeList mistakes={[]} counts={COUNTS} analysed={5} onShowView={(view) => shown.push(view)} />)

  const counts = within(screen.getByRole('list', { name: 'Mistakes by severity' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toEqual(['3 blunders', '2 mistakes', '1 inaccuracy'])
  expect(screen.queryByRole('heading', { name: 'What goes wrong most' })).not.toBeInTheDocument()
  expect(screen.queryByRole('list', { name: /^Mistakes by (type|game phase)/ })).not.toBeInTheDocument()

  const link = screen.getByRole('link', { name: 'Progress' })
  expect(link).toHaveAttribute('href', '#progress')
  fireEvent.click(link)
  expect(shown).toEqual(['progress'])
})

it('names every label as the statistics do', () => {
  const mistakes = MISTAKE_LABELS.map((label, index) => stored(2 * index, [label], 'opening'))
  render(<MistakeList mistakes={mistakes} counts={COUNTS} analysed={5} onShowView={noop} />)

  expect(types()).toEqual([
    'Hung piece',
    'Missed capture',
    'Missed threat',
    'Missed mate',
    'Allowed mate',
    'Missed fork',
    'Missed pin',
    'Missed skewer',
    'Missed discovered attack',
  ])
  expect(types()).toEqual(MISTAKE_LABELS.map((label) => MISTAKE_LABEL_NAMES[label]))
})

it('shows no summary when there are no mistakes', () => {
  render(
    <MistakeList mistakes={[]} counts={{ blunder: 0, mistake: 0, inaccuracy: 0 }} analysed={2} onShowView={noop} />,
  )

  expect(screen.getByText('No mistakes found in the games analysed so far.')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Progress' })).not.toBeInTheDocument()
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
  render(<MistakeList mistakes={mistakes} counts={COUNTS} analysed={1} onShowView={noop} />)

  expect(types()).toEqual(['Other', 'Hung piece', 'Other', 'Hung piece, Missed pin'])
  expect(screen.queryByText(/zwischenzug/)).not.toBeInTheDocument()
})

it('shows a status line while types are being worked out, and calls no mistake "Other" until then', () => {
  const mistakes = [stored(0, []), stored(2, ['hung-piece'], 'opening')]
  const view = render(<MistakeList mistakes={mistakes} counts={COUNTS} analysed={1} typesPending onShowView={noop} />)

  expect(screen.getByRole('status')).toHaveTextContent(/^Working out mistake types…$/)
  expect(types()).toEqual(['Not worked out yet', 'Hung piece'])
  expect(screen.queryByText('Other')).not.toBeInTheDocument()

  view.rerender(<MistakeList mistakes={mistakes} counts={COUNTS} analysed={1} onShowView={noop} />)
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  expect(types()).toEqual(['Other', 'Hung piece'])
})
