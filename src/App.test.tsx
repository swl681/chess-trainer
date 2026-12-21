import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { lichessGame, ndjsonFetch } from './lib/__fixtures__/lichess'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function importAs(username: string) {
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: username } })
  fireEvent.click(screen.getByRole('button', { name: /^Import/ }))
}

it('starts with no games', async () => {
  render(<App />)
  expect(screen.getByRole('heading', { name: 'Chess Trainer' })).toBeInTheDocument()
  expect(await screen.findByText('No games yet. Import some to get started.')).toBeInTheDocument()
})

it('imports games from Lichess and lists them', async () => {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    ndjsonFetch([lichessGame(), lichessGame({ id: 'second22', createdAt: 1_700_000_100_000, winner: 'black' })], calls),
  )
  render(<App />)
  await importAs('TestUser')

  expect(await screen.findByText('Added 2 games.')).toBeInTheDocument()
  expect(calls[0]).toContain('/api/games/user/TestUser?')
  expect(new URL(calls[0]).searchParams.get('max')).toBe('500')

  const rows = within(await screen.findByRole('table')).getAllByRole('row').slice(1)
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('Opponent (845)')
  expect(rows[0]).toHaveTextContent('Loss')
  expect(rows[1]).toHaveTextContent('Win')

  // A second import asks only for games newer than the ones stored.
  expect(await screen.findByRole('button', { name: 'Import new games' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Import new games' }))
  expect(await screen.findByText('Added 0 games. 2 games already imported.')).toBeInTheDocument()
  expect(new URL(calls[1]).searchParams.get('since')).toBe('1700000100001')
})

it('shows a message for an unknown user', async () => {
  vi.stubGlobal('fetch', async () => new Response('', { status: 404 }))
  render(<App />)
  await importAs('NoSuchUser')

  expect(await screen.findByRole('alert')).toHaveTextContent('Lichess has no user named "NoSuchUser".')
})

it('asks for a username before importing', async () => {
  const fetchSpy = vi.fn()
  vi.stubGlobal('fetch', fetchSpy)
  render(<App />)
  await importAs('')

  expect(await screen.findByRole('alert')).toHaveTextContent('Enter your Lichess username.')
  expect(fetchSpy).not.toHaveBeenCalled()
})

it('imports an uploaded PGN file', async () => {
  render(<App />)
  const input = await screen.findByLabelText('Or upload PGN files')
  const file = new File(['[White "A"]\n[Black "B"]\n\n1. e4 e5 1-0'], 'games.pgn', { type: 'application/x-chess-pgn' })
  fireEvent.change(input, { target: { files: [file] } })

  expect(await screen.findByText('Added 1 game.')).toBeInTheDocument()
  expect(within(await screen.findByRole('table')).getAllByRole('row')[1]).toHaveTextContent('A vs B')
})
