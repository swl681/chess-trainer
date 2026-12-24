import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RealApp from './App'
import { DETAILS_SETTING, DETAILS_VERSION } from './lib/analysis/backfill'
import { fakeEngine, scholarsMateScript, storedGame } from './lib/__fixtures__/engine'
import { EngineDownloadError } from './lib/engine/download'
import { GameStore } from './lib/store'
import { syncCards } from './lib/training/cardSync'
import { type DrillFixture, scandinavian, scotch } from './lib/training/drillFixtures'
import type { ReviewCard } from './lib/training/types'

/** The app without the pause in which a new drill ignores answers, which has tests of its own. */
function TestApp(props: Parameters<typeof RealApp>[0]) {
  return <RealApp answerGuardMs={0} {...props} />
}

const HABIT = 'Before you move: checks, captures, threats. Yours, then theirs.'
const DAY = 86_400_000

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  window.location.hash = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Runs `action` on the database the app uses. */
async function withStore<T>(action: (store: GameStore) => Promise<T>): Promise<T> {
  const store = await GameStore.open()
  try {
    return await action(store)
  } finally {
    store.close()
  }
}

/**
 * Stores analysed games with their cards. The cards named in `first` were
 * answered before and are overdue, so they open the session in that order.
 */
async function seed(fixtures: DrillFixture[], first: string[] = []) {
  await withStore(async (store) => {
    await store.addGames(fixtures.map((fixture) => fixture.game))
    for (const { game, analysis, mistakes } of fixtures) await store.saveAnalysis(analysis, game.playedAt, mistakes)
    // The labels are up to date, so the app has no old mistakes to work through
    // and starts no card sync of its own at some later moment.
    await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
    await syncCards(store)
    const cards = await Promise.all(first.map((id) => store.getCard(id)))
    await store.putCards(
      cards.map((card, index) => ({
        ...(card as ReviewCard),
        reviews: 1,
        streak: 1,
        intervalDays: 1,
        lastReviewedAt: Date.now() - 2 * DAY,
        dueAt: Date.now() - DAY + index,
      })),
    )
  })
}

const card = (id: string) => withStore((store) => store.getCard(id)) as Promise<ReviewCard>

/** Opens the app on the Train screen and starts a session. */
async function startSession(app = <TestApp createEngine={vi.fn()} />) {
  window.location.hash = '#train'
  const view = render(app)
  fireEvent.click(await screen.findByRole('button', { name: 'Start training' }))
  await screen.findByText(/^Drill 1 of \d+$/)
  return view
}

/** Plays a move through the board's text input, as jsdom has no layout for the squares. */
function play(move: string) {
  fireEvent.change(screen.getByLabelText('Your move'), { target: { value: move } })
  fireEvent.click(screen.getByRole('button', { name: 'Play move' }))
}

/** The Train screen, once storage has opened. */
const train = async () => within(await screen.findByRole('region', { name: /^(Train|Session finished)$/ }))

it('switches between Games and Train and keeps the view in the address', async () => {
  render(<TestApp createEngine={vi.fn()} />)
  const nav = within(screen.getByRole('navigation', { name: 'Views' }))
  expect(await screen.findByRole('region', { name: 'Import games' })).toBeInTheDocument()
  expect(nav.getByRole('link', { name: 'Games' })).toHaveAttribute('aria-current', 'page')
  expect(nav.getByRole('link', { name: 'Train' })).not.toHaveAttribute('aria-current')

  fireEvent.click(nav.getByRole('link', { name: 'Train' }))
  expect(window.location.hash).toBe('#train')
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Train', level: 2 })).toHaveFocus())
  expect(nav.getByRole('link', { name: 'Train' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('region', { name: 'Import games' })).not.toBeInTheDocument()

  fireEvent.click(nav.getByRole('link', { name: 'Games' }))
  expect(window.location.hash).toBe('#games')
  expect(screen.getByRole('region', { name: 'Import games' })).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import games' })).toHaveFocus())
  expect(screen.queryByRole('heading', { name: 'Train' })).not.toBeInTheDocument()
})

it('opens on Train after a reload and follows the back button', async () => {
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)
  expect(await screen.findByRole('heading', { name: 'Train', level: 2 })).toBeInTheDocument()

  // What the browser does on Back: the hash changes and the page is told.
  window.location.hash = '#games'
  fireEvent(window, new HashChangeEvent('hashchange'))
  expect(await screen.findByRole('region', { name: 'Import games' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Train' })).not.toBeInTheDocument()
})

it('says what to do when no games are imported', async () => {
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)

  expect(
    await (await train()).findByText('There is nothing to train yet. Import your games on the Games screen first, then analyse them.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Start/ })).not.toBeInTheDocument()
  fireEvent.click((await train()).getByRole('button', { name: 'Go to Games' }))
  expect(window.location.hash).toBe('#games')
  expect(screen.getByRole('region', { name: 'Import games' })).toBeInTheDocument()
  // The button that was pressed is hidden now, so the focus moves on with the view.
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import games' })).toHaveFocus())
})

it('says so when the games are not analysed yet', async () => {
  await withStore((store) => store.addGames([scandinavian().game]))
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)

  expect(await (await train()).findByText(/^Your games are not analysed yet\. Start the analysis on the Games screen\./)).toBeInTheDocument()
  expect((await train()).getByRole('button', { name: 'Go to Games' })).toBeInTheDocument()
})

it('explains that it does not know the side of the user in uploaded games', async () => {
  const { game, analysis, mistakes } = scandinavian('unknown')
  await withStore(async (store) => {
    await store.addGames([{ ...game, source: 'pgn' }])
    await store.saveAnalysis(analysis, game.playedAt, mistakes)
  })
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)

  expect(
    await (await train()).findByText(/^The app does not know which side you played in your analysed games, so it cannot make drills/),
  ).toHaveTextContent('type your name on the Games screen as it appears in the files and upload them again, or import the games with your Lichess username.')
  expect(await withStore((store) => store.countCards())).toBe(0)
})

it('says so when the analysed games give no drills', async () => {
  // A game without mistakes, and a second one that waits for its analysis.
  const { game, analysis } = scandinavian()
  await withStore(async (store) => {
    await store.addGames([game, scotch().game])
    await store.saveAnalysis({ ...analysis, evals: analysis.evals.map(() => ({ cp: 20 })) }, game.playedAt, [])
  })
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)

  expect(
    await (await train()).findByText('The games analysed so far gave no drills. Analyse the rest of your games on the Games screen.'),
  ).toBeInTheDocument()
})

it('says when the next drill is due when nothing is due now', async () => {
  await seed([scandinavian()])
  await withStore(async (store) => {
    const cards = await store.listCards()
    await store.putCards(
      cards.map((each, index) => ({ ...each, reviews: 1, streak: 1, intervalDays: 1, dueAt: Date.now() + (index + 2) * 3_600_000 })),
    )
  })
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)

  expect(await (await train()).findByText(/^Nothing is due right now\. The next drill is due in 2 hours\./)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Start/ })).not.toBeInTheDocument()
  const counts = within((await train()).getByRole('list', { name: 'Your drills' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toEqual(['0 to review now', '0 new in reserve', '5 still being learned', '0 well known'])
})

it('makes the cards when Train opens and counts them in plain words', async () => {
  const { game, analysis, mistakes } = scandinavian()
  await withStore(async (store) => {
    await store.addGames([game])
    await store.saveAnalysis(analysis, game.playedAt, mistakes)
  })
  window.location.hash = '#train'
  // StrictMode mounts everything twice. The cards must still be made once.
  render(
    <StrictMode>
      <TestApp createEngine={vi.fn()} />
    </StrictMode>,
  )

  expect(await (await train()).findByRole('button', { name: 'Start training' })).toBeInTheDocument()
  const counts = within((await train()).getByRole('list', { name: 'Your drills' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toEqual(['0 to review now', '5 new in reserve', '0 still being learned', '0 well known'])
  expect((await train()).getByText(/^A session has up to 10 drills/)).toHaveTextContent(
    'A session has up to 10 drills from your own games, at most 5 of them new. ' +
      'New drills from your newest games come first. There is no need to get through all of the new ones.',
  )
  expect(await withStore((store) => store.countCards())).toBe(5)
})

it('accepts the best move in a find the better move drill and saves the card', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  const createEngine = vi.fn()
  await startSession(<TestApp createEngine={createEngine} />)

  // A new drill starts at its prompt.
  await vi.waitFor(() =>
    expect(screen.getByRole('heading', { name: 'You played Bf4 here. Find a better move.', level: 3 })).toHaveFocus(),
  )
  expect(screen.getByText(HABIT)).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Chess board, you are to move' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Open game on Lichess' })).not.toBeInTheDocument()

  play('O-O-O')

  expect(await within((await train()).getByRole('status')).findByText('Correct.')).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus())
  const link = screen.getByRole('link', { name: 'Open game on Lichess' })
  expect(link).toHaveAttribute('href', 'https://lichess.org/scandi01#20')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener')
  // The board takes no further move once the drill is solved.
  expect(screen.queryByLabelText('Your move')).not.toBeInTheDocument()
  // The best move needs no engine.
  expect(createEngine).not.toHaveBeenCalled()

  const saved = await card('find-better-move:scandi01:20')
  expect(saved).toMatchObject({ reviews: 2, streak: 2, lapses: 0, intervalDays: 3 })
  expect(saved.dueAt).toBeGreaterThan(Date.now() + 2 * DAY)
})

it('counts only the first answer of a find the better move drill', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  await startSession()

  play('Bf4')
  const status = within((await train()).getByRole('status'))
  expect(await status.findByText('That is the move you played in the game. The best move was O-O-O.')).toBeInTheDocument()
  // It comes with the reason, which may follow the verdict a moment later.
  expect(await status.findByText(/^Green arrow: the best move\. Red arrow: yours\./)).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus())
  // The arrows are also described in words for a screen reader.
  expect(screen.getByText(/the best move/, { selector: '.board-hidden p' })).toHaveTextContent(/your move/)
  const lapsed = await card('find-better-move:scandi01:20')
  expect(lapsed).toMatchObject({ reviews: 2, streak: 0, lapses: 1, intervalDays: 0 })
  expect(lapsed.dueAt).toBeLessThan(Date.now() + 11 * 60_000)

  // The board went back to the position, and the user may try again.
  const put = vi.spyOn(GameStore.prototype, 'putCards')
  play('O-O-O')
  expect(await status.findByText('Correct.')).toBeInTheDocument()
  expect(status.queryByText(/Green arrow/)).not.toBeInTheDocument()
  expect(put).not.toHaveBeenCalled()
  expect(await card('find-better-move:scandi01:20')).toEqual(lapsed)
})

it('asks the engine about another move, with one engine for the session', async () => {
  await seed([scandinavian(), scotch()], ['find-better-move:scandi01:20', 'find-better-move:scotch01:19'])
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  // Evaluations are from White's side. In the first game, where the user is
  // White, both ways of castling are fine and nothing else is. In the second,
  // where the user is Black, only the knight taking on g3 is.
  const engine = fakeEngine(async (fen, call) => {
    if (call === 1) await gate
    if (fen.includes(' b ')) return fen.includes('R4RK1') || fen.includes('2KR3R') ? { cp: 20 } : { cp: -400 }
    return fen.includes('2NQ2n1') ? { cp: -80 } : { cp: 400 }
  })
  const createEngine = vi.fn(async () => engine)
  const view = await startSession(<TestApp createEngine={createEngine} />)
  expect(createEngine).not.toHaveBeenCalled()

  play('O-O')
  const status = within((await train()).getByRole('status'))
  expect(await status.findByText('Checking your move...')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
  release()
  expect(await status.findByText("Good, that also works. The engine's choice was O-O-O.")).toBeInTheDocument()
  expect(status.queryByText('Checking your move...')).not.toBeInTheDocument()
  expect(await card('find-better-move:scandi01:20')).toMatchObject({ reviews: 2, streak: 2, lapses: 0 })

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByText('Drill 2 of 4')).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'You played Bf5 here. Find a better move.' })).toHaveFocus())
  play('a6')
  expect(await screen.findByText('Not quite. The best move was Nxg3.')).toBeInTheDocument()
  expect(await card('find-better-move:scotch01:19')).toMatchObject({ reviews: 2, lapses: 1 })

  expect(createEngine).toHaveBeenCalledTimes(1)
  expect(engine.disposed).toBe(false)
  view.unmount()
  await vi.waitFor(() => expect(engine.disposed).toBe(true))
})

it('does not count a move the engine could not check', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  const before = await card('find-better-move:scandi01:20')
  const engine = fakeEngine(scholarsMateScript)
  const createEngine = vi.fn(async () => engine).mockRejectedValueOnce(new Error('Engine did not start in time'))
  await startSession(<TestApp createEngine={createEngine} />)

  play('O-O')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The chess engine could not check that move, so it does not count. Try the move again, try another one, or skip this drill.',
  )
  expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
  expect(await card('find-better-move:scandi01:20')).toEqual(before)

  // The next move starts the engine again.
  play('O-O')
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus())
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(createEngine).toHaveBeenCalledTimes(2)
  expect((await card('find-better-move:scandi01:20')).reviews).toBe(2)

  // Ending the session lets the engine go.
  fireEvent.click(screen.getByRole('button', { name: 'End session' }))
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Session finished' })).toHaveFocus())
  await vi.waitFor(() => expect(engine.disposed).toBe(true))
})

it('takes the threat of the opponent in a spot the threat drill', async () => {
  await seed([scandinavian()], ['spot-threat:scandi01:24'])
  await startSession()

  expect(screen.getByRole('heading', { name: 'Your opponent is to move. What are they threatening?' })).toBeInTheDocument()
  expect(screen.getByText("Play your opponent's move on the board.")).toBeInTheDocument()
  expect(screen.queryByText(HABIT)).not.toBeInTheDocument()
  // The user sits on their own side and moves the pieces of the opponent.
  expect(screen.getByRole('img', { name: 'Chess board, your opponent is to move' })).toBeInTheDocument()
  expect(screen.getByText(/^Black to move\./, { selector: '.board-hidden p' })).toBeInTheDocument()

  play('bxc4')

  const status = within((await train()).getByRole('status'))
  expect(await status.findByText('Correct. bxc4 was the threat.')).toBeInTheDocument()
  expect(status.getByText(/In the game it was your move here/)).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus())
  // One answer only: the board is back at the position and takes no move.
  expect(screen.queryByLabelText('Your move')).not.toBeInTheDocument()
  expect(screen.getByText(/the threat/, { selector: '.board-hidden p' })).toBeInTheDocument()
  expect(await card('spot-threat:scandi01:24')).toMatchObject({ reviews: 2, streak: 2, lapses: 0 })
})

it('shows the threat after a wrong answer in a spot the threat drill', async () => {
  await seed([scandinavian()], ['spot-threat:scandi01:24'])
  await startSession()

  play('h6')

  const status = within((await train()).getByRole('status'))
  expect(await status.findByText('Not quite. The threat was bxc4.')).toBeInTheDocument()
  expect(screen.getByText(/the threat/, { selector: '.board-hidden p' })).toHaveTextContent(/your answer/)
  expect(screen.queryByLabelText('Your move')).not.toBeInTheDocument()
  expect(await card('spot-threat:scandi01:24')).toMatchObject({ reviews: 2, streak: 0, lapses: 1 })
})

it('asks whether a safe move is safe', async () => {
  await seed([scandinavian()], ['safe-or-blunder:scandi01:14'])
  await startSession()

  expect(screen.getByRole('heading', { name: 'You are about to play h3. Is it safe?' })).toBeInTheDocument()
  expect(screen.getByText(HABIT)).toBeInTheDocument()
  // The board only shows the move. There is nothing to play.
  expect(screen.queryByLabelText('Your move')).not.toBeInTheDocument()
  expect(screen.getByText(/the move you are about to play/, { selector: '.board-hidden p' })).toBeInTheDocument()
  const answers = within(screen.getByRole('group', { name: 'Is h3 safe?' }))

  fireEvent.click(answers.getByRole('button', { name: 'Safe' }))

  expect(await within((await train()).getByRole('status')).findByText('Correct. h3 was safe.')).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus())
  expect(screen.queryByRole('button', { name: 'Blunder' })).not.toBeInTheDocument()
  expect(await card('safe-or-blunder:scandi01:14')).toMatchObject({ reviews: 2, streak: 2, lapses: 0 })
})

it('shows the refutation when a blunder was called safe', async () => {
  await seed([scandinavian()], ['safe-or-blunder:scandi01:20'])
  await startSession()
  expect(screen.getByRole('heading', { name: 'You are about to play Bf4. Is it safe?' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Safe' }))

  const status = within((await train()).getByRole('status'))
  expect(await status.findByText('Not safe. It loses to Qxf4.')).toBeInTheDocument()
  expect(status.getByText('The board shows the position after Bf4. Red arrow: the reply.')).toBeInTheDocument()
  // The position after the move, with the opponent to play the refutation.
  expect(screen.getByRole('img', { name: 'Chess board after Bf4' })).toBeInTheDocument()
  expect(screen.getByText(/Bf4\. Black to move\./, { selector: '.board-hidden p' })).toBeInTheDocument()
  expect(screen.getByText(/the reply that punishes it/, { selector: '.board-hidden p' })).toBeInTheDocument()
  expect(await card('safe-or-blunder:scandi01:20')).toMatchObject({ reviews: 2, streak: 0, lapses: 1 })
})

it('accepts a blunder that was called a blunder', async () => {
  await seed([scandinavian()], ['safe-or-blunder:scandi01:20'])
  await startSession()

  fireEvent.click(screen.getByRole('button', { name: 'Blunder' }))

  expect(await within((await train()).getByRole('status')).findByText('Correct. It loses to Qxf4.')).toBeInTheDocument()
  expect(await card('safe-or-blunder:scandi01:20')).toMatchObject({ reviews: 2, streak: 2, lapses: 0 })
})

it('goes through a session and sums it up', async () => {
  await seed([scandinavian()])
  await startSession()

  // Five new cards of one game: a session takes two drills of a game.
  expect(screen.getByText('Drill 1 of 2')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'You played Bf4 here. Find a better move.' })).toBeInTheDocument()
  play('O-O-O')
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))

  expect(await screen.findByText('Drill 2 of 2')).toBeInTheDocument()
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Your opponent is to move. What are they threatening?' })).toHaveFocus())
  play('h6')
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))

  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Session finished', level: 2 })).toHaveFocus())
  expect((await train()).getByText('1 of 2 drills right')).toBeInTheDocument()
  const missed = within((await train()).getByRole('list', { name: 'Missed drills by kind' })).getAllByRole('listitem')
  expect(missed.map((item) => item.textContent)).toEqual(['1 spot the threat'])
  expect((await train()).getByText('1 drill comes back in 10 minutes.')).toBeInTheDocument()
  const counts = within(await (await train()).findByRole('list', { name: 'Your drills' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toEqual(['0 to review now', '3 new in reserve', '2 still being learned', '0 well known'])

  // The drills that had to wait are next.
  fireEvent.click((await train()).getByRole('button', { name: 'Start another session' }))
  expect(await screen.findByText('Drill 1 of 2')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'You played a3 here. Find a better move.' })).toBeInTheDocument()
})

it('starts with the newest game, also for cards made before cards had a date', async () => {
  const old = scandinavian()
  const recent = scotch()
  await seed([
    { ...old, game: { ...old.game, playedAt: Date.now() - 300 * DAY } },
    { ...recent, game: { ...recent.game, playedAt: Date.now() - DAY } },
  ])
  await withStore(async (store) => {
    const cards = await store.listCards()
    // The older game has the older cards, which used to come first.
    await store.putCards(
      cards.map((card) => ({ ...card, playedAt: undefined, createdAt: card.gameId === 'scandi01' ? 1 : 2 })),
    )
  })
  await startSession()

  expect(screen.getByRole('heading', { name: 'You played Bf5 here. Find a better move.' })).toBeInTheDocument()
})

it('adds an answer to the stored card when another tab answered it during the session', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  await startSession()
  const other = await card('find-better-move:scandi01:20')
  await withStore((store) => store.putCards([{ ...other, reviews: 5, lapses: 3, ease: 1.9, streak: 0, intervalDays: 0 }]))

  play('O-O-O')
  await screen.findByText('Correct.')

  await vi.waitFor(async () =>
    expect(await card('find-better-move:scandi01:20')).toMatchObject({ reviews: 6, lapses: 3, ease: 1.9, streak: 1 }),
  )
})

it('ends a session early and keeps what was answered', async () => {
  await seed([scandinavian()])
  await startSession()
  play('O-O-O')
  await screen.findByRole('button', { name: 'Next' })

  fireEvent.click(screen.getByRole('button', { name: 'End session' }))

  expect(await screen.findByRole('heading', { name: 'Session finished' })).toBeInTheDocument()
  expect((await train()).getByText('1 of 1 drill right')).toBeInTheDocument()
  expect((await train()).queryByRole('list', { name: 'Missed drills by kind' })).not.toBeInTheDocument()
  expect((await card('find-better-move:scandi01:20')).reviews).toBe(1)
})

it('goes back to the overview when a session is ended before any answer', async () => {
  await seed([scandinavian()])
  await startSession()

  fireEvent.click(screen.getByRole('button', { name: 'End session' }))

  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Train', level: 2 })).toHaveFocus())
  expect(await (await train()).findByRole('button', { name: 'Start training' })).toBeInTheDocument()
  expect(await withStore(async (store) => (await store.listCards()).every((each) => each.reviews === 0))).toBe(true)
})

it('has no link to Lichess for an uploaded game', async () => {
  const fixture = scandinavian()
  await seed([{ ...fixture, game: { ...fixture.game, source: 'pgn' } }])
  await startSession()

  play('O-O-O')

  expect(await screen.findByRole('button', { name: 'Next' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Open game on Lichess' })).not.toBeInTheDocument()
})

it('says so when an answer could not be saved', async () => {
  await seed([scandinavian()])
  await startSession()
  vi.spyOn(GameStore.prototype, 'putCards').mockRejectedValueOnce(new DOMException('The disk is full', 'QuotaExceededError'))

  play('O-O-O')

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'That answer could not be saved, so this drill will come back as if it was not answered.',
  )
})

const SCHOLARS_MATE_PGN = `[White "Opponent"]
[Black "TestUser"]
[UTCDate "2024.03.05"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`

it('keeps the analysis running while Train is shown, and makes the cards when it ends', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const engine = fakeEngine(async (fen, call) => {
    if (call === 4) await gate
    return scholarsMateScript(fen)
  })
  render(<TestApp createEngine={async () => engine} />)
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: 'TestUser' } })
  const file = new File([SCHOLARS_MATE_PGN], 'games.pgn', { type: 'application/x-chess-pgn' })
  fireEvent.change(screen.getByLabelText('Or upload PGN files'), { target: { files: [file] } })
  await screen.findByText('0 of 1 game analysed.')
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  expect(await screen.findByText('Game 1 of 1, position 3 of 8.')).toBeInTheDocument()

  // Over to Train while the engine is still busy with the game.
  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  expect(
    await (await train()).findByText(
      'Your games are being analysed... 0 of 1 game done. Drills appear here as soon as a finished game gives some.',
    ),
  ).toBeInTheDocument()
  expect(screen.queryByText(/^Your games are not analysed yet\./)).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Analyse games' })).not.toBeInTheDocument()
  expect(engine.disposed).toBe(false)

  // The analysis ends while Train is shown, and the drills appear there.
  release()
  expect(await (await train()).findByRole('button', { name: 'Start training' })).toBeInTheDocument()
  const counts = within((await train()).getByRole('list', { name: 'Your drills' })).getAllByRole('listitem')
  expect(counts[1]).toHaveTextContent('3 new in reserve')

  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  const analysis = within(screen.getByRole('region', { name: 'Analyse games' }))
  expect(analysis.getByText('Analysis finished. 1 game analysed.')).toBeInTheDocument()
  expect(analysis.getByText('1 of 1 game analysed. Nothing left to do.')).toBeInTheDocument()
  expect(engine.disposed).toBe(true)
})

it('leads from a finished analysis straight into a session', async () => {
  render(<TestApp createEngine={async () => fakeEngine(scholarsMateScript)} />)
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: 'TestUser' } })
  const file = new File([SCHOLARS_MATE_PGN], 'games.pgn', { type: 'application/x-chess-pgn' })
  fireEvent.change(screen.getByLabelText('Or upload PGN files'), { target: { files: [file] } })
  await screen.findByText('0 of 1 game analysed.')
  const analysis = within(screen.getByRole('region', { name: 'Analyse games' }))
  expect(analysis.queryByRole('button', { name: 'Start training' })).not.toBeInTheDocument()
  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))

  fireEvent.click(await analysis.findByRole('button', { name: 'Start training' }))
  expect(await screen.findByText(/^Drill 1 of \d+$/)).toBeInTheDocument()
  expect(window.location.hash).toBe('#train')

  // Back on Games the same place leads back into the session, which is still at its drill.
  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  fireEvent.click(analysis.getByRole('button', { name: 'Continue training' }))
  expect(await screen.findByText(/^Drill 1 of \d+$/)).toBeInTheDocument()
})

it('marks the page while a drill is on the screen, for the layout of a phone on its side', async () => {
  await seed([scandinavian()])
  await startSession()
  await vi.waitFor(() => expect(screen.getByRole('main')).toHaveClass('training'))
  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  expect(screen.getByRole('main')).not.toHaveClass('training')
  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  fireEvent.click(await screen.findByRole('button', { name: 'End session' }))
  expect(screen.getByRole('main')).not.toHaveClass('training')
})

it('says so when the finished analysis gave no drill to practise', async () => {
  const engine = fakeEngine()
  render(<TestApp createEngine={async () => engine} />)
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: 'TestUser' } })
  const file = new File(['[White "TestUser"]\n[Black "B"]\n\n1. e4 e5 1-0'], 'games.pgn')
  fireEvent.change(screen.getByLabelText('Or upload PGN files'), { target: { files: [file] } })
  await screen.findByText('0 of 1 game analysed.')
  fireEvent.click(screen.getByRole('button', { name: 'Start analysis' }))
  expect(await screen.findByText(/^No drill is ready to practise right now\./)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Start training' })).not.toBeInTheDocument()
})

/**
 * Games that are not analysed yet, newest first, and an engine that knows
 * them and then waits for `release`. With `pauseAfter` it also waits after
 * that many games, for `goOn`.
 */
function waitingGames(count: number, pauseAfter = count) {
  const games = Array.from({ length: count }, (_, index) => ({
    ...scandinavian().game,
    id: `scandi${index}`,
    playedAt: 1_700_000_000_000 - index * DAY,
  }))
  const { evals } = scandinavian().analysis
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let goOn!: () => void
  const pause = new Promise<void>((resolve) => (goOn = resolve))
  const engine = fakeEngine(async (_fen, call) => {
    if (call > count * evals.length) await gate
    else if (call > pauseAfter * evals.length) await pause
    return evals[(call - 1) % evals.length]
  })
  const last = { ...storedGame({ id: 'last0000' }), playedAt: 1 }
  return { games: [...games, last], engine, release, goOn }
}

const analysisPanel = async () => within(await screen.findByRole('region', { name: 'Analyse games' }))

it('offers training during the analysis once a session would be worth it', async () => {
  // Two drills of each game fit into a session, and five new ones in all.
  const { games, engine, release } = waitingGames(3)
  await withStore((store) => store.addGames(games))
  render(<TestApp createEngine={async () => engine} />)
  const analysis = await analysisPanel()
  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))

  const start = await analysis.findByRole('button', { name: 'Start training' })
  expect(analysis.getByText('You can start training already. The analysis goes on meanwhile.')).toBeInTheDocument()
  expect(analysis.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
  fireEvent.click(start)
  expect(await screen.findByText('Drill 1 of 5')).toBeInTheDocument()
  expect(engine.disposed).toBe(false)
  release()
})

it('does not offer a session of a few drills during the analysis, only at its end', async () => {
  const { games, engine, release } = waitingGames(1)
  await withStore((store) => store.addGames(games))
  render(<TestApp createEngine={async () => engine} />)
  const analysis = await analysisPanel()
  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))
  // More than five cards are there, but a session takes two drills of one game.
  await vi.waitFor(async () => expect(await withStore((store) => store.countCards())).toBeGreaterThanOrEqual(5))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(analysis.queryByRole('button', { name: 'Start training' })).not.toBeInTheDocument()

  release()
  fireEvent.click(await analysis.findByRole('button', { name: 'Start training' }))
  expect(await screen.findByText('Drill 1 of 2')).toBeInTheDocument()
})

it('looks for new drills at most every 15 seconds during an analysis once there are enough', async () => {
  const { games, engine, release, goOn } = waitingGames(7, 3)
  await withStore((store) => store.addGames(games))
  const syncs = vi.spyOn(GameStore.prototype, 'listKeys')
  render(<TestApp createEngine={async () => engine} />)
  const analysis = await analysisPanel()
  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))
  await analysis.findByRole('button', { name: 'Start training' }, { timeout: 5000 })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const before = syncs.mock.calls.length
  goOn()
  await vi.waitFor(() => expect(engine.calls.length).toBeGreaterThan(7 * 28), { timeout: 10_000 })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(syncs.mock.calls.length).toBe(before)

  // The end of the run looks again, whatever the time.
  release()
  await vi.waitFor(() => expect(syncs.mock.calls.length).toBeGreaterThan(before))
}, 15_000)

it('starts another session from the Games screen when the last one is still summed up on Train', async () => {
  const { games, engine, release } = waitingGames(3)
  await withStore((store) => store.addGames(games))
  release()
  render(<TestApp createEngine={vi.fn(async () => fakeEngine()).mockResolvedValueOnce(engine)} />)
  const analysis = await analysisPanel()
  fireEvent.click(analysis.getByRole('button', { name: 'Start analysis' }))
  await analysis.findByText(/^Analysis finished/)
  fireEvent.click(await analysis.findByRole('button', { name: 'Start training' }))
  await screen.findByText(/^Drill 1 of/)
  const safe = screen.queryByRole('button', { name: 'Safe' })
  if (safe) fireEvent.click(safe)
  else play('a3')
  await screen.findByRole('button', { name: 'Next' })
  fireEvent.click(screen.getByRole('button', { name: 'End session' }))
  await screen.findByRole('heading', { name: 'Session finished' })

  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  fireEvent.click(await analysis.findByRole('button', { name: 'Start training' }))
  expect(await screen.findByText(/^Drill 1 of/)).toBeInTheDocument()
})

it('holds back the notice of a new version while a session is open behind another screen', async () => {
  const listeners = new EventTarget()
  const waiting = {
    postMessage: (_message: unknown, ports?: MessagePort[]) => ports?.[0].postMessage('two'),
  }
  const registration = Object.assign(new EventTarget(), { waiting, installing: null, active: null, update: async () => {} })
  const container = Object.assign(listeners, { controller: null, register: async () => registration })
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { serviceWorker: container }))
  document.head.innerHTML = '<meta name="app-version" content="one">'
  await seed([scandinavian()])
  await startSession()
  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(screen.queryByText('A new version is ready.')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  fireEvent.click(await screen.findByRole('button', { name: 'End session' }))
  expect(await screen.findByText('A new version is ready.')).toBeInTheDocument()
  document.head.replaceChildren()
})

it('starts a new engine after the engine broke down on a move', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  const before = await card('find-better-move:scandi01:20')
  const broken = fakeEngine(() => {
    throw new Error('The engine stopped')
  })
  const working = fakeEngine(() => ({ cp: 20 }))
  const createEngine = vi.fn(async () => working).mockResolvedValueOnce(broken)
  await startSession(<TestApp createEngine={createEngine} />)

  play('O-O')
  expect(await screen.findByRole('alert')).toHaveTextContent(/^The chess engine could not check that move/)
  // The broken engine is let go at once, not kept for the rest of the session.
  await vi.waitFor(() => expect(broken.disposed).toBe(true))
  expect(await card('find-better-move:scandi01:20')).toEqual(before)

  play('O-O')
  expect(await screen.findByText("Good, that also works. The engine's choice was O-O-O.")).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Skip this one' })).not.toBeInTheDocument()
  expect(createEngine).toHaveBeenCalledTimes(2)
  expect(working.disposed).toBe(false)
  expect((await card('find-better-move:scandi01:20')).reviews).toBe(2)
})

it('says that the engine is loading for a move, and names the connection when it cannot be downloaded', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  let fail!: (reason: Error) => void
  const createEngine = () => new Promise<never>((_resolve, reject) => (fail = reject))
  await startSession(<TestApp createEngine={createEngine} />)

  play('O-O')
  expect(await screen.findByText('Loading the chess engine...')).toBeInTheDocument()
  fail(new EngineDownloadError('no connection'))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /^The chess engine could not be downloaded, so that move does not count\. Check your internet connection\./,
  )
  expect(screen.queryByText('Loading the chess engine...')).not.toBeInTheDocument()
})

it('lets the user skip a drill whose move the engine can never check', async () => {
  await seed([scandinavian()], ['find-better-move:scandi01:20'])
  const before = await card('find-better-move:scandi01:20')
  const createEngine = vi.fn(async () =>
    fakeEngine(() => {
      throw new Error('The engine stopped')
    }),
  )
  await startSession(<TestApp createEngine={createEngine} />)
  expect(screen.queryByRole('button', { name: 'Skip this one' })).not.toBeInTheDocument()

  play('O-O')
  await screen.findByRole('alert')
  play('h4')
  await vi.waitFor(() => expect(createEngine).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()

  fireEvent.click(await screen.findByRole('button', { name: 'Skip this one' }))

  // On to the next drill, without the alert, and the card is as it was.
  expect(await screen.findByText('Drill 2 of 2')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(await card('find-better-move:scandi01:20')).toEqual(before)
  // A skipped drill is not counted in the summary.
  fireEvent.click(screen.getByRole('button', { name: 'End session' }))
  expect(await screen.findByRole('heading', { name: 'Train', level: 2 })).toBeInTheDocument()
})

it('keeps the session when the user looks at the games and comes back', async () => {
  await seed([scandinavian()])
  const engine = fakeEngine(() => ({ cp: 20 }))
  await startSession(<TestApp createEngine={async () => engine} />)
  play('O-O')
  await screen.findByText("Good, that also works. The engine's choice was O-O-O.")
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByText('Drill 2 of 2')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  expect(screen.queryByText('Drill 2 of 2')).not.toBeVisible()
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import games' })).toHaveFocus())
  // The session is still open, and so is its engine.
  expect(engine.disposed).toBe(false)

  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  expect(screen.getByText('Drill 2 of 2')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Your opponent is to move. What are they threatening?' })).toBeVisible()
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Train', level: 2 })).toHaveFocus())
  play('bxc4')
  expect(await screen.findByText('Correct. bxc4 was the threat.')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByRole('heading', { name: 'Session finished' })).toBeInTheDocument()
  expect((await train()).getByText('2 of 2 drills right')).toBeInTheDocument()
  await vi.waitFor(() => expect(engine.disposed).toBe(true))
})

it('holds the card sync back while a session is open', async () => {
  await seed([scandinavian()])
  const keys = vi.spyOn(GameStore.prototype, 'listKeys')
  await startSession()
  // Opening Train ran the sync once.
  await vi.waitFor(() => expect(keys).toHaveBeenCalledTimes(1))

  // Coming back to Train asks for a sync, as every visit does. It has to wait.
  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(keys).toHaveBeenCalledTimes(1)

  // It runs when the session is over.
  fireEvent.click(screen.getByRole('button', { name: 'End session' }))
  await vi.waitFor(() => expect(keys).toHaveBeenCalledTimes(2))
})

it('runs a waiting card sync when the user leaves Train in the middle of a session', async () => {
  await seed([scandinavian()])
  const keys = vi.spyOn(GameStore.prototype, 'listKeys')
  await startSession()
  await vi.waitFor(() => expect(keys).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(keys).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  await vi.waitFor(() => expect(keys).toHaveBeenCalledTimes(2))
})

it('says so when the cards could not be brought up to date, and tries again on request', async () => {
  const { game, analysis, mistakes } = scandinavian()
  await withStore(async (store) => {
    await store.addGames([game])
    await store.saveAnalysis(analysis, game.playedAt, mistakes)
  })
  vi.spyOn(GameStore.prototype, 'listKeys').mockRejectedValueOnce(new Error('The disk is broken'))
  window.location.hash = '#train'
  render(<TestApp createEngine={vi.fn()} />)

  expect(await screen.findByRole('alert')).toHaveTextContent('Your drills could not be brought up to date with your games.')
  expect(screen.queryByText('Preparing your drills...')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await (await train()).findByRole('button', { name: 'Start training' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('does not bring back a card that was deleted while its drill was on the screen', async () => {
  await seed([scandinavian()])
  await startSession()
  await withStore((store) => store.deleteCards(['find-better-move:scandi01:20']))

  play('O-O-O')
  await screen.findByRole('button', { name: 'Next' })
  await new Promise((resolve) => setTimeout(resolve, 30))

  expect(await card('find-better-move:scandi01:20')).toBeUndefined()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('takes the message about a failed save away with the drill it was about', async () => {
  await seed([scandinavian()])
  await startSession()
  vi.spyOn(GameStore.prototype, 'putCards').mockRejectedValueOnce(new DOMException('The disk is full', 'QuotaExceededError'))
  play('O-O-O')
  expect(await screen.findByRole('alert')).toHaveTextContent(/^That answer could not be saved/)

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))

  expect(await screen.findByText('Drill 2 of 2')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('saves the next answer after an answer that could not be saved', async () => {
  await seed([scandinavian()])
  await startSession()
  vi.spyOn(GameStore.prototype, 'putCards').mockRejectedValueOnce(new DOMException('The disk is full', 'QuotaExceededError'))
  play('O-O-O')
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('Drill 2 of 2')

  play('bxc4')
  await screen.findByText('Correct. bxc4 was the threat.')

  await vi.waitFor(async () => expect((await card('spot-threat:scandi01:24')).reviews).toBe(1))
  expect((await card('find-better-move:scandi01:20')).reviews).toBe(0)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('counts the cards for the summary only when the last answer is saved', async () => {
  await seed([scandinavian()])
  await startSession()
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const put = GameStore.prototype.putCards
  vi.spyOn(GameStore.prototype, 'putCards').mockImplementation(async function (this: GameStore, cards) {
    await gate
    return put.call(this, cards)
  })
  play('O-O-O')
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  await screen.findByText('Drill 2 of 2')
  fireEvent.click(screen.getByRole('button', { name: 'End session' }))
  expect(await screen.findByRole('heading', { name: 'Session finished' })).toBeInTheDocument()

  // The answer is still on its way into storage: no counts yet, and no old ones either.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.queryByRole('list', { name: 'Your drills' })).not.toBeInTheDocument()

  release()
  const counts = within(await (await train()).findByRole('list', { name: 'Your drills' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toEqual(['0 to review now', '4 new in reserve', '1 still being learned', '0 well known'])
})
