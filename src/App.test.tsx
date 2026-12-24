import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { openDB } from 'idb'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { analyseGame } from './lib/analysis/analyseGame'
import { DETAILS_SETTING, DETAILS_VERSION } from './lib/analysis/backfill'
import { classifyMistake } from './lib/classify'
import { EngineDownloadError } from './lib/engine/download'
import { ageAnalyses, fakeEngine, hangingEngine, scholarsMateScript, storedGame } from './lib/__fixtures__/engine'
import { lichessGame, lichessServer } from './lib/__fixtures__/lichess'
import { GameStore } from './lib/store'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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
    lichessServer([lichessGame(), lichessGame({ id: 'second22', createdAt: 1_700_000_100_000, winner: 'black' })], calls),
  )
  render(<App />)
  await importAs('TestUser')

  expect(await screen.findByText('Added 2 games. You have reached the start of your Lichess history.')).toBeInTheDocument()
  expect(calls[1]).toContain('/api/games/user/TestUser?')
  expect(new URL(calls[1]).searchParams.get('max')).toBe('500')

  const rows = within(await screen.findByRole('table')).getAllByRole('row').slice(1)
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('Opponent (845)')
  expect(rows[0]).toHaveTextContent('Loss')
  expect(rows[1]).toHaveTextContent('Win')

  // A second import asks only for games newer than the ones stored, and says nothing of those it has.
  calls.length = 0
  expect(await screen.findByRole('button', { name: 'Import new games' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Import new games' }))
  expect(await screen.findByText('No new games.')).toBeInTheDocument()
  expect(new URL(calls[1]).searchParams.get('since')).toBe('1700000100001')
})

it('says what an import did and what remains', async () => {
  const at = (id: string, createdAt: number, more = {}) => lichessGame({ id, createdAt: 1_700_000_000_000 + createdAt, ...more })
  const account = [
    at('game0001', 1),
    at('slowgame', 2, { status: 'started' }),
    ...Array.from({ length: 120 }, (_, i) => at(`v${1000000 + i}`, 10 + i, { variant: 'chess960' })),
    ...Array.from({ length: 99 }, (_, i) => at(`g${1000000 + i}`, 1000 + i)),
  ]
  vi.stubGlobal('fetch', lichessServer(account))
  render(<App />)
  fireEvent.change(await screen.findByLabelText('How many'), { target: { value: '100' } })
  await importAs('TestUser')
  expect(
    await screen.findByText(
      'Added 100 games. 120 games skipped (variants or no moves). 1 game still in progress: it is added once finished. There may be older games: use "Load older games" to get them.',
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument()

  account[1].status = 'mate'
  account[0].analysis = [{ eval: 1 }]
  fireEvent.click(await screen.findByRole('button', { name: 'Import new games' }))
  expect(
    await screen.findByText(
      'Added 1 game. Updated 1 stored game with more data from Lichess. The next analysis checks it again and removes drills that no longer apply.',
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: 'Check for Lichess analysis' }))
  expect(await screen.findByText('No new Lichess analysis found.')).toBeInTheDocument()
})

it('offers older games after an import that found only variants, and points to them', async () => {
  const account = Array.from({ length: 2101 }, (_, i) =>
    lichessGame({ id: `v${1000000 + i}`, createdAt: 1_700_000_000_000 + i, variant: i === 0 ? 'standard' : 'chess960' }),
  )
  vi.stubGlobal('fetch', lichessServer(account))
  render(<App />)
  fireEvent.change(await screen.findByLabelText('How many'), { target: { value: '100' } })
  await importAs('TestUser')
  expect(await screen.findByText(/^Added 0 games\. 2,100 games skipped .* There may be older games/, {}, { timeout: 5000 })).toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: 'Load older games' }))
  expect(await screen.findByText('Added 1 game. You have reached the start of your Lichess history.')).toBeInTheDocument()
})

it('shows a message for an unknown user', async () => {
  vi.stubGlobal('fetch', async () => new Response('', { status: 404 }))
  render(<App />)
  await importAs('NoSuchUser')

  expect(await screen.findByRole('alert')).toHaveTextContent('Lichess did not find games for NoSuchUser. Check the spelling of the username.')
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

const SCHOLARS_MATE_PGN = `[White "Opponent"]
[Black "TestUser"]
[UTCDate "2024.03.05"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`

async function uploadPgn(text: string, username = '') {
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: username } })
  const file = new File([text], 'games.pgn', { type: 'application/x-chess-pgn' })
  fireEvent.change(screen.getByLabelText('Or upload PGN files'), { target: { files: [file] } })
  await screen.findByText(/^Added \d+ games?\.$/)
  // The Start button works once the screen has counted the new games.
  await screen.findByText(/^0 of \d+ games? analysed\.$/)
}

function panel(name: string) {
  return within(screen.getByRole('region', { name }))
}

it('has nothing to analyse before games are imported', async () => {
  const createEngine = vi.fn()
  render(<App createEngine={createEngine} />)

  expect(await screen.findByText('No games to analyse yet.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Start analysis' })).toBeDisabled()
  expect(screen.getByText('Analyse your games to see your mistakes here.')).toBeInTheDocument()
  expect(createEngine).not.toHaveBeenCalled()
})

it('analyses the imported games and lists the mistakes', async () => {
  const engine = fakeEngine(scholarsMateScript)
  const createEngine = vi.fn(async () => engine)
  render(<App createEngine={createEngine} />)
  await uploadPgn(SCHOLARS_MATE_PGN, 'TestUser')

  // Nothing starts the engine until the user asks for the analysis.
  expect(createEngine).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))

  expect(await screen.findByText('Analysis finished. 1 game analysed.')).toBeInTheDocument()
  expect(await screen.findByText('1 of 1 game analysed. Nothing left to do.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Start analysis' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  expect(engine.disposed).toBe(true)

  const mistakes = panel('Your mistakes')
  const counts = within(mistakes.getByRole('list', { name: 'Mistakes by severity' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toEqual(['1 blunder', '0 mistakes', '0 inaccuracies'])
  const rows = within(mistakes.getByRole('table')).getAllByRole('row')
  expect(rows).toHaveLength(2)
  expect(within(rows[0]).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'Date',
    'Move',
    'Type',
    'Best move',
    'Severity',
    'Phase',
  ])
  expect(within(rows[1]).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
    new Date(Date.UTC(2024, 2, 5)).toLocaleDateString(),
    '3... Nf6',
    // From the app's own classifier: the mate on f7 was already threatened.
    'Allowed mate, Missed threat',
    'g6',
    'Blunder',
    'Opening',
  ])

  // The tallies by type and by phase are on the Progress screen, and a link leads there.
  expect(mistakes.queryByRole('heading', { name: 'What goes wrong most' })).not.toBeInTheDocument()
  expect(mistakes.queryByRole('list', { name: /^Mistakes by (type|game phase)/ })).not.toBeInTheDocument()
  expect(mistakes.getByRole('link', { name: 'Progress' })).toHaveAttribute('href', '#progress')
})

it('lists the mistakes of both sides when the user colour is unknown, with an injected classifier', async () => {
  const script = (fen: string) =>
    // After 2. Qh5 the script calls White clearly worse, so that move is flagged too.
    fen.startsWith('rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b')
      ? { cp: -300, best: 'b8c6' }
      : scholarsMateScript(fen)
  render(
    <App
      createEngine={async () => fakeEngine(script)}
      classify={(flagged) => (flagged.allowedMate ? ['allowed-mate', 'missed-threat'] : [])}
    />,
  )
  await uploadPgn(SCHOLARS_MATE_PGN)
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  await screen.findByText('Analysis finished. 1 game analysed.')

  const rows = within(await panel('Your mistakes').findByRole('table')).getAllByRole('row')
  const cells = rows.map((row) => Array.from(row.children, (cell) => cell.textContent).slice(1))
  expect(cells).toEqual([
    ['Move', 'Type', 'Best move', 'Severity', 'Phase'],
    ['3... Nf6', 'Allowed mate, Missed threat', 'g6', 'Blunder', 'Opening'],
    ['2. Qh5', 'Other', '', 'Blunder', 'Opening'],
  ])
})

it('shows progress while analysing and stops on request', async () => {
  const engine = hangingEngine()
  render(<App createEngine={async () => engine} />)
  await uploadPgn(SCHOLARS_MATE_PGN)
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))

  const analysis = panel('Analyse games')
  expect(await analysis.findByText('Game 1 of 1.')).toBeInTheDocument()
  // Only the steady message is announced. The counter stays outside the live region.
  expect(analysis.getByRole('status')).toHaveTextContent(/^Analysing your games…$/)
  const bar = analysis.getByRole('progressbar', { name: 'Analysis progress' })
  expect(bar).toHaveAttribute('max', '1')
  expect(bar).toHaveAttribute('aria-valuetext', 'Game 1 of 1.')
  expect(analysis.getByRole('status')).not.toContainElement(bar)
  expect(analysis.getByRole('button', { name: 'Start analysis' })).toBeDisabled()

  fireEvent.click(analysis.getByRole('button', { name: 'Stop' }))
  expect(await analysis.findByText('Analysis stopped. 0 games analysed. Start again to continue.')).toBeInTheDocument()
  expect(engine.disposed).toBe(true)
  expect(analysis.getByText('0 of 1 game analysed.')).toBeInTheDocument()
  expect(analysis.getByRole('button', { name: 'Start analysis' })).toBeEnabled()
})

it('shows a message when the engine fails, and can be started again', async () => {
  const createEngine = vi
    .fn(async () => fakeEngine(scholarsMateScript))
    .mockRejectedValueOnce(new Error('Engine did not start in time'))
    .mockRejectedValueOnce(new Error('Engine did not start in time'))
  render(<App createEngine={createEngine} />)
  await uploadPgn(SCHOLARS_MATE_PGN)
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The chess engine could not be started, so the analysis was paused. The games analysed so far are saved. Start again to continue.',
  )
  expect(screen.getByText('0 of 1 game analysed.')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  expect(await screen.findByText('Analysis finished. 1 game analysed.')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('says that the engine is loading, and names the connection when it cannot be downloaded', async () => {
  let fail!: (reason: Error) => void
  const createEngine = vi.fn(
    (_options?: { signal?: AbortSignal }) => new Promise<never>((_resolve, reject) => (fail = reject)),
  )
  render(<App createEngine={createEngine} />)
  await uploadPgn(SCHOLARS_MATE_PGN)
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  expect(await screen.findByText('Loading the chess engine...')).toBeInTheDocument()
  expect(screen.queryByText('Analysing your games…')).not.toBeInTheDocument()

  fail(new EngineDownloadError('no connection'))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The chess engine could not be downloaded, so the analysis was paused. Check your internet connection. The games analysed so far are saved. Start again to continue.',
  )
  // The user is told at the first failure, not after a second wait.
  expect(createEngine).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Start analysis' })).toBeEnabled()
})

it('can be stopped while the engine is still loading', async () => {
  const createEngine = (options?: { signal?: AbortSignal }) =>
    new Promise<never>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
  render(<App createEngine={createEngine} />)
  await uploadPgn(SCHOLARS_MATE_PGN)
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  await screen.findByText('Loading the chess engine...')
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  expect(await screen.findByText('Analysis stopped. 0 games analysed. Start again to continue.')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('says when a game could not be analysed', async () => {
  // Stored directly, because the importer would not let a broken game in.
  const db = await GameStore.open()
  await db.addGames([
    { id: 'broken', source: 'pgn', white: { name: 'A' }, black: { name: 'B' }, result: '*', playedAt: 5, moves: 'e4 Qh7' },
  ])
  db.close()
  render(<App createEngine={async () => fakeEngine()} />)

  fireEvent.click(await screen.findByRole('button', { name: 'Start analysis' }))
  expect(await screen.findByText('Analysis finished. 0 games analysed.')).toBeInTheDocument()
  expect(
    await screen.findByText('1 of 1 game analysed. Nothing left to do. 1 game could not be analysed and was skipped.'),
  ).toBeInTheDocument()
  expect(screen.getByText('No mistakes found in the games analysed so far.')).toBeInTheDocument()
})

it('keeps the position counter moving outside the live region', async () => {
  // The engine answers the first three positions and then waits.
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const engine = fakeEngine(async (fen, call) => {
    if (call === 4) await gate
    return scholarsMateScript(fen)
  })
  render(<App createEngine={async () => engine} />)
  await uploadPgn(SCHOLARS_MATE_PGN)
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))

  const analysis = panel('Analyse games')
  expect(await analysis.findByText('Game 1 of 1, position 3 of 8.')).toBeInTheDocument()
  expect(analysis.getByRole('status')).toHaveTextContent(/^Analysing your games…$/)

  release()
  expect(await analysis.findByText('Analysis finished. 1 game analysed.')).toBeInTheDocument()
  expect(analysis.getByRole('status')).toHaveTextContent(/^Analysis finished\. 1 game analysed\./)
})

it('remembers the username typed for a PGN upload', async () => {
  const first = render(<App createEngine={vi.fn()} />)
  await uploadPgn(SCHOLARS_MATE_PGN, 'TestUser')
  first.unmount()

  render(<App createEngine={vi.fn()} />)
  expect(await screen.findByLabelText('Lichess username')).toHaveValue('TestUser')
})

it('asks to close other tabs while an older version of the app blocks the upgrade', async () => {
  // Another tab still has the database open as version 1 of the app made it.
  const old = await openDB('chess-trainer', 1, {
    upgrade(database) {
      const games = database.createObjectStore('games', { keyPath: 'id' })
      games.createIndex('playedAt', 'playedAt')
      games.createIndex('importedFor', ['importedFor', 'playedAt'])
      database.createObjectStore('settings')
    },
  })
  render(<App createEngine={vi.fn()} />)

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This app is open in another tab that uses an older version. Close the other tabs of this app to continue.',
  )
  expect(screen.queryByRole('region', { name: 'Import games' })).not.toBeInTheDocument()

  old.close()
  expect(await screen.findByRole('region', { name: 'Import games' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('ignores a slow earlier refresh that finishes after a newer one', async () => {
  render(<App createEngine={async () => fakeEngine(scholarsMateScript)} />)
  await uploadPgn(SCHOLARS_MATE_PGN)

  // The next refresh reads "0 analysed", which is true now, but answers late.
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let answered = false
  const count = vi.spyOn(GameStore.prototype, 'countAnalysedGames').mockImplementationOnce(async () => {
    await gate
    answered = true
    return 0
  })
  // Uploading the same file again changes nothing but refreshes the screen.
  const file = new File([SCHOLARS_MATE_PGN], 'games.pgn', { type: 'application/x-chess-pgn' })
  fireEvent.change(screen.getByLabelText('Or upload PGN files'), { target: { files: [file] } })
  await screen.findByText('Added 0 games. 1 game already imported.')
  await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1))

  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  expect(await screen.findByText('1 of 1 game analysed. Nothing left to do.')).toBeInTheDocument()

  release()
  await vi.waitFor(() => expect(answered).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(screen.getByText('1 of 1 game analysed. Nothing left to do.')).toBeInTheDocument()
  expect(panel('Your mistakes').getAllByRole('row')).toHaveLength(2)
})

it('works out labels and phases for mistakes stored by an earlier version, once', async () => {
  // A game analysed before labels and phases existed: the mistake has neither.
  const db = await GameStore.open()
  const game = storedGame({ userColor: 'black', clocks: [6000, 6000, 5900, 5800, 5700, 5432, 5600] })
  await db.addGames([game])
  const { analysis, mistakes } = await analyseGame(game, { getEngine: () => fakeEngine(scholarsMateScript) })
  await db.saveAnalysis(
    analysis,
    game.playedAt,
    mistakes.map((flagged) => ({ ...flagged, labels: [] })),
  )
  expect((await db.listMistakes())[0]).not.toHaveProperty('phase')
  db.close()

  const classify = vi.fn(classifyMistake)
  const first = render(<App createEngine={vi.fn()} classify={classify} />)
  const cells = async () => {
    const mistakes = within(await screen.findByRole('region', { name: 'Your mistakes' }))
    return Array.from((await mistakes.findAllByRole('row'))[1].children, (cell) => cell.textContent).slice(1)
  }
  await vi.waitFor(async () =>
    expect(await cells()).toEqual(['3... Nf6', 'Allowed mate, Missed threat', 'g6', 'Blunder', 'Opening']),
  )
  expect(classify).toHaveBeenCalledTimes(1)
  first.unmount()

  // The stored record was rewritten, with the clock, and the next visit does no more work.
  const check = await GameStore.open()
  expect((await check.listMistakes())[0]).toMatchObject({
    labels: ['allowed-mate', 'missed-threat'],
    phase: 'opening',
    clockSeconds: 54.32,
  })
  check.close()
  render(<App createEngine={vi.fn()} classify={classify} />)
  expect(await cells()).toEqual(['3... Nf6', 'Allowed mate, Missed threat', 'g6', 'Blunder', 'Opening'])
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(classify).toHaveBeenCalledTimes(1)
})

/** Stores a Scholar's Mate with `copies` unlabelled mistakes, as an earlier version of the app left them. */
async function storeOldMistakes(copies: number) {
  const db = await GameStore.open()
  const game = storedGame({ userColor: 'black' })
  await db.addGames([game])
  const { analysis, mistakes } = await analyseGame(game, { getEngine: () => fakeEngine(scholarsMateScript) })
  const many = Array.from({ length: copies }, (_, index) => ({ ...mistakes[0], ply: 5 + 2 * index, labels: [] }))
  await db.saveAnalysis(analysis, game.playedAt, many)
  db.close()
}

async function storedDetailsVersion() {
  const db = await GameStore.open()
  const version = await db.getSetting(DETAILS_SETTING)
  db.close()
  return version
}

/** Waits until the stored mistakes have their types and the screen shows them. */
async function typesWorkedOut() {
  await vi.waitFor(() =>
    expect(within(screen.getByRole('region', { name: 'Your mistakes' })).getByRole('status')).toBeEmptyDOMElement(),
  )
}

/** The Type column of the latest mistakes. */
function mistakeTypes(): (string | null)[] {
  const rows = within(screen.getByRole('region', { name: 'Your mistakes' })).getAllByRole('row')
  return rows.slice(1).map((row) => row.children[2].textContent)
}

/** Stands in for the Web Locks API and holds every request until `release` is called. */
function heldLocks() {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const request = vi.fn(async (_name: string, options: { signal?: AbortSignal }, callback: () => Promise<unknown>) => {
    await gate
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    return callback()
  })
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: { request } }))
  return { release, request }
}

it('says that mistake types are being worked out, and shows no "Other" until they are', async () => {
  await storeOldMistakes(2)
  const locks = heldLocks()
  render(<App createEngine={vi.fn()} classify={() => ['hung-piece']} />)

  const mistakes = within(await screen.findByRole('region', { name: 'Your mistakes' }))
  expect(mistakes.getByRole('status')).toHaveTextContent(/^Working out mistake types…$/)
  expect(mistakes.queryByText('Other')).not.toBeInTheDocument()
  expect(mistakes.getAllByText('Not worked out yet')).toHaveLength(2)

  locks.release()
  await vi.waitFor(() => expect(mistakes.getByRole('status')).toBeEmptyDOMElement())
  expect(mistakes.queryByText('Not worked out yet')).not.toBeInTheDocument()
  expect(mistakes.getAllByText('Hung piece')).toHaveLength(2)
})

it('shows no status line when no stored mistake waits for its type', async () => {
  render(<App createEngine={async () => fakeEngine(scholarsMateScript)} />)
  await uploadPgn(SCHOLARS_MATE_PGN, 'TestUser')
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  await screen.findByText('Analysis finished. 1 game analysed.')

  const mistakes = panel('Your mistakes')
  await mistakes.findByRole('table')
  expect(mistakes.getByRole('status')).toBeEmptyDOMElement()
})

it('refreshes the screen while mistake types are being worked out', async () => {
  await storeOldMistakes(60)
  // Every look at the clock is a second later, so each saved batch may refresh.
  let clock = 1_800_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1000))
  const loads = vi.spyOn(GameStore.prototype, 'countMistakesBySeverity')
  render(<App createEngine={vi.fn()} classify={() => ['hung-piece']} />)

  await typesWorkedOut()
  expect(mistakeTypes()).toEqual(Array.from({ length: 50 }, () => 'Hung piece'))
  // The first load, one per batch of 25 (three batches) and the last one.
  expect(loads).toHaveBeenCalledTimes(5)
})

it('does not refresh more than once a second while mistake types are being worked out', async () => {
  await storeOldMistakes(60)
  const loads = vi.spyOn(GameStore.prototype, 'countMistakesBySeverity')
  render(<App createEngine={vi.fn()} classify={() => ['hung-piece']} />)

  await typesWorkedOut()
  // The whole run takes far less than a second here: the first load and the last.
  expect(loads).toHaveBeenCalledTimes(2)
})

it('works out mistake types once under StrictMode', async () => {
  await storeOldMistakes(3)
  const classify = vi.fn(classifyMistake)
  render(
    <StrictMode>
      <App createEngine={vi.fn()} classify={classify} />
    </StrictMode>,
  )

  await typesWorkedOut()
  expect(mistakeTypes()).toHaveLength(3)
  expect(mistakeTypes()).not.toContain('Not worked out yet')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(classify).toHaveBeenCalledTimes(3)
  expect(await storedDetailsVersion()).toBe(DETAILS_VERSION)
})

it('stops working out mistake types when the screen is left, without recording completion', async () => {
  await storeOldMistakes(3)
  const locks = heldLocks()
  const classify = vi.fn(classifyMistake)
  const view = render(<App createEngine={vi.fn()} classify={classify} />)
  await screen.findByText('Working out mistake types…')
  await vi.waitFor(() => expect(locks.request).toHaveBeenCalledTimes(1))
  expect(locks.request.mock.calls[0][1].signal?.aborted).toBe(false)

  view.unmount()
  expect(locks.request.mock.calls[0][1].signal?.aborted).toBe(true)
  locks.release()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(classify).not.toHaveBeenCalled()
  expect(await storedDetailsVersion()).toBeUndefined()
})

it('shows the types another tab worked out while this one waited', async () => {
  await storeOldMistakes(2)
  const locks = heldLocks()
  render(<App createEngine={vi.fn()} classify={vi.fn()} />)
  await screen.findByText('Working out mistake types…')

  // The other tab finishes the work, then lets go of the lock.
  const other = await GameStore.open()
  const waiting = await other.listMistakes()
  await other.saveMistakeDetails(
    waiting.map((expected) => ({ expected, details: { labels: ['missed-pin' as const], phase: 'opening' as const } })),
  )
  await other.setSetting(DETAILS_SETTING, DETAILS_VERSION)
  other.close()
  locks.release()

  await typesWorkedOut()
  expect(mistakeTypes()).toEqual(['Missed pin', 'Missed pin'])
})

it('says how many games will be checked again, and does so with the usual button', async () => {
  const db = await GameStore.open()
  await db.addGames([
    storedGame({ id: 'one', userColor: 'black' }),
    storedGame({ id: 'two', userColor: 'black' }),
    storedGame({ id: 'new', userColor: 'black' }),
  ])
  for (const id of ['one', 'two']) {
    const { analysis, mistakes } = await analyseGame(storedGame({ id, userColor: 'black' }), {
      getEngine: () => fakeEngine(scholarsMateScript),
    })
    await db.saveAnalysis(analysis, 1, mistakes.map((flagged) => ({ ...flagged, labels: [] })))
  }
  db.close()
  await ageAnalyses()
  render(<App createEngine={async () => fakeEngine(scholarsMateScript)} />)

  const analysis = within(await screen.findByRole('region', { name: 'Analyse games' }))
  expect(await analysis.findByText('2 of 3 games analysed.')).toBeInTheDocument()
  expect(
    analysis.getByText(
      '2 games are due to be checked again. Until then the results and drills from them stay in use. Drills that no longer apply after the check will be removed.',
    ),
  ).toBeInTheDocument()

  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))
  expect(await analysis.findByText('Analysis finished. 3 games analysed.')).toBeInTheDocument()
  expect(await analysis.findByText('3 of 3 games analysed. Nothing left to do.')).toBeInTheDocument()
  expect(analysis.queryByText(/checked again/)).not.toBeInTheDocument()
  expect(analysis.getByRole('button', { name: 'Start analysis' })).toBeDisabled()
})

it('can start when every game is analysed but some are due to be checked again', async () => {
  const db = await GameStore.open()
  const game = storedGame({ userColor: 'black' })
  await db.addGames([game])
  await db.saveAnalysis({ gameId: game.id, source: 'engine', evals: [], analysedAt: 1 }, 1, [])
  db.close()
  await ageAnalyses()
  render(<App createEngine={async () => hangingEngine()} />)

  const analysis = within(await screen.findByRole('region', { name: 'Analyse games' }))
  expect(await analysis.findByText('1 of 1 game analysed.')).toBeInTheDocument()
  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))
  expect(await analysis.findByText(/^Game 1 of 1/)).toBeInTheDocument()
  expect(analysis.getByText(/^1 game is due to be checked again\. Until then the results and drills from it stay in use\. Drills that no longer apply after the check will be removed\.$/)).toBeInTheDocument()
})
