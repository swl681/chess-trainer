import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { MistakePatterns } from '../lib/store'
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
