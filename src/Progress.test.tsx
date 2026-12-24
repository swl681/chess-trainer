import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RealApp from './App'
import { ProgressView } from './components/dashboard/ProgressView'
import { ageAnalyses, fakeEngine, hangingEngine, scholarsMateScript } from './lib/__fixtures__/engine'
import { DETAILS_SETTING, DETAILS_VERSION } from './lib/analysis/backfill'
import { DAY_MS, analysis, card, game, gamesWithBlunders, mistake, sevenGames } from './lib/stats/testHelpers'
import type { StatsSource } from './lib/stats'
import { GameStore, type StoredAnalysis } from './lib/store'
import { syncCards } from './lib/training/cardSync'
import { scandinavian } from './lib/training/drillFixtures'
import type { ReviewCard } from './lib/training/types'

/** The app without the waits that have tests of their own. */
function TestApp(props: Parameters<typeof RealApp>[0]) {
  return <RealApp answerGuardMs={0} progressRefreshMs={0} createEngine={vi.fn()} {...props} />
}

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
 * Stores games, analyses, mistakes and cards as given. The stored mistakes
 * are marked as up to date, so the app does not work out their types again
 * in the background.
 */
async function seed(source: StatsSource, cards: ReviewCard[] = []) {
  await withStore(async (store) => {
    await store.addGames([...source.games])
    for (const each of source.analyses) {
      const played = source.games.find((stored) => stored.id === each.gameId)?.playedAt ?? 0
      await store.saveAnalysis(
        each as StoredAnalysis,
        played,
        source.mistakes.filter((flagged) => flagged.gameId === each.gameId),
      )
    }
    await store.putCards(cards)
    await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
  })
}

async function openProgress(app = <TestApp />) {
  window.location.hash = '#progress'
  const view = render(app)
  await screen.findByRole('heading', { name: 'Progress', level: 2 })
  await vi.waitFor(() => expect(screen.queryByText('Loading your numbers…')).not.toBeInTheDocument())
  return view
}

/** The paragraphs whose whole text, links included, reads like this. */
function paragraphs(text: string | RegExp): Element[] {
  return Array.from(document.querySelectorAll('p')).filter((each) =>
    typeof text === 'string' ? each.textContent === text : text.test(each.textContent ?? ''),
  )
}

const region = (name: string) => within(screen.getByRole('region', { name }))

/** The sentences at the top. */
function findings(): (string | null)[] {
  return within(screen.getByRole('list', { name: 'Main findings' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)
}

/** The tiles of a group: for each its name, its number and the lines below it. */
function tiles(name: string): string[][] {
  return Array.from(screen.getByRole('region', { name }).querySelectorAll('.chart-tile'), (tile) =>
    Array.from(tile.children, (line) => line.textContent ?? ''),
  )
}

/** The rows of a bar list: name, value, share and note. */
function bars(name: string): string[][] {
  return region(name)
    .getAllByRole('listitem')
    .map((row) =>
      ['.chart-bar-label', '.chart-bar-value strong', '.chart-bar-share', '.chart-bar-note'].map(
        (part) => row.querySelector(part)?.textContent ?? '',
      ),
    )
}

/** The parts of a segment bar: name, value and share. */
function segments(name: string): string[][] {
  return region(name)
    .getAllByRole('listitem')
    .map((row) =>
      ['.chart-segment-label', '.chart-segment-value strong', '.chart-segment-share'].map(
        (part) => row.querySelector(part)?.textContent ?? '',
      ),
    )
}

function tableRows(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .map((row) => Array.from(row.children, (cell) => cell.textContent ?? ''))
}

/** The number of blunders the key numbers give. */
function blunders(): number {
  return Number(/^(\d+) blunders?,/.exec(tiles('Your analysed games in numbers')[3]?.[2] ?? '')?.[1])
}

const NOW = Date.now()

/** Four cards: one due, one mature, one still being learned and one new. */
function fourCards(): ReviewCard[] {
  return [
    card('find-better-move:g1:4', {
      reviews: 2,
      lapses: 1,
      intervalDays: 1,
      lastReviewedAt: NOW - DAY_MS,
      dueAt: NOW - 1000,
    }),
    card('find-better-move:g1:20', {
      reviews: 2,
      intervalDays: 30,
      lastReviewedAt: NOW - 10 * DAY_MS,
      dueAt: NOW + 20 * DAY_MS,
    }),
    card('spot-threat:g2:19', {
      kind: 'spot-threat',
      reviews: 1,
      intervalDays: 1,
      lastReviewedAt: NOW - 2 * DAY_MS,
      dueAt: NOW + DAY_MS,
    }),
    card('safe-or-blunder:g2:41', { kind: 'safe-or-blunder' }),
  ]
}

it('adds Progress to the navigation, keeps it in the address and moves the focus', async () => {
  render(<TestApp />)
  const nav = within(screen.getByRole('navigation', { name: 'Views' }))
  expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual(['Games', 'Train', 'Progress'])
  await screen.findByRole('region', { name: 'Import games' })
  expect(screen.queryByRole('heading', { name: 'Progress' })).not.toBeInTheDocument()

  fireEvent.click(nav.getByRole('link', { name: 'Progress' }))
  expect(window.location.hash).toBe('#progress')
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Progress', level: 2 })).toHaveFocus())
  expect(nav.getByRole('link', { name: 'Progress' })).toHaveAttribute('aria-current', 'page')
  expect(nav.getByRole('link', { name: 'Games' })).not.toHaveAttribute('aria-current')
  expect(screen.queryByRole('region', { name: 'Import games' })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Train' })).not.toBeInTheDocument()

  fireEvent.click(nav.getByRole('link', { name: 'Train' }))
  expect(window.location.hash).toBe('#train')
  expect(screen.queryByRole('heading', { name: 'Progress' })).not.toBeInTheDocument()

  // What the browser does on Back.
  window.location.hash = '#progress'
  fireEvent(window, new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Progress', level: 2 })).toHaveFocus())
})

it('opens on Progress after a reload and says so when there are no games', async () => {
  await openProgress()
  const progress = region('Progress')
  expect(paragraphs('No games yet. Import some on Games to see your progress here.')).toHaveLength(1)
  expect(screen.queryByRole('heading', { name: 'Key numbers' })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Training' })).not.toBeInTheDocument()

  fireEvent.click(progress.getByRole('link', { name: 'Games' }))
  expect(window.location.hash).toBe('#games')
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import games' })).toHaveFocus())
})

it('points to the Games view when no game is analysed yet', async () => {
  await seed({ games: [game('a'), game('b')], analyses: [], mistakes: [] })
  await openProgress()
  const progress = region('Progress')
  expect(
    paragraphs('None of your 2 games is analysed yet. Start the analysis on Games to see your progress here.'),
  ).toHaveLength(1)
  expect(progress.getByRole('link', { name: 'Games' })).toHaveAttribute('href', '#games')
  expect(screen.queryByRole('heading', { name: 'Key numbers' })).not.toBeInTheDocument()
})

it('explains it when the side of the user is unknown in every analysed game', async () => {
  await seed({
    games: [game('a', { userColor: undefined }), game('b', { userColor: undefined }), game('c')],
    analyses: [analysis('a'), analysis('b')],
    mistakes: [mistake('a', 2), mistake('a', 3)],
  })
  await openProgress()
  const progress = region('Progress')
  expect(
    progress.getByText(
      'Your 2 analysed games do not say which side you played, so your mistakes cannot be told from your opponents’.',
    ),
  ).toBeInTheDocument()
  expect(
    paragraphs(
      'To fix it, type your name on Games as it appears in the files and upload them again, or import the games with your Lichess username.',
    ),
  ).toHaveLength(1)
  expect(screen.queryByRole('heading', { name: 'Key numbers' })).not.toBeInTheDocument()
})

it('says so when no game could be analysed', async () => {
  await seed({ games: [game('a')], analyses: [analysis('a', 'The moves could not be replayed')], mistakes: [] })
  await openProgress()
  expect(
    paragraphs('Your game could not be analysed, so there is nothing to count yet. Import more games on Games.'),
  ).toHaveLength(1)
})

it('has good news when the analysed games hold no blunder and no mistake', async () => {
  await seed({
    games: [game('a'), game('b', { playedAt: 2 * DAY_MS }), game('c', { playedAt: 3 * DAY_MS })],
    analyses: [analysis('a'), analysis('b'), analysis('c')],
    // An inaccuracy and a blunder by the opponent: neither counts.
    mistakes: [mistake('a', 2, { severity: 'inaccuracy' }), mistake('b', 3)],
  })
  await openProgress()

  expect(region('Progress').getByText('No blunders or mistakes in your 3 analysed games. Well played.')).toBeInTheDocument()
  expect(findings()).toEqual(['Not enough games yet to show a trend: 3 of the 20 analysed games it needs.'])
  expect(tiles('Your analysed games in numbers')).toEqual([
    ['Games analysed', '3'],
    ['Blunders per game', '0.0'],
    ['Games with a blunder', '0 of 3', '0%'],
    ['Blunders and mistakes', '0', '0 blunders, 0 mistakes'],
  ])
  // Nothing to break down, so those sections are left out. Training stays.
  for (const name of ['What goes wrong most', 'When it happens', 'By time control', 'Over time']) {
    expect(screen.queryByRole('heading', { name })).not.toBeInTheDocument()
  }
  expect(paragraphs('No drills yet. Open Train to practise the positions where you went wrong.')).toHaveLength(1)
  expect(screen.getByText('Only your own moves in analysed games are counted.')).toBeInTheDocument()
})

it('shows every section with the numbers of the stored games', async () => {
  await seed(sevenGames(), fourCards())
  await openProgress()

  // Each section is a panel with a heading of the second level, in this order.
  expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
    'Progress',
    'Key numbers',
    'What goes wrong most',
    'When it happens',
    'By time control',
    'Over time',
    'Training',
  ])
  // The charts sit one level below the panels.
  expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
    'Your analysed games in numbers',
    'Blunders and mistakes by type',
    // The titles say what is counted: the first two both kinds, the clock chart blunders only.
    'Blunders and mistakes by move number',
    'Blunders and mistakes by game phase',
    'Blunders by time left on the clock',
    'Blunders per game by time control',
    'Your 4 drills',
    'Right at the first try',
  ])
  expect(screen.queryByRole('heading', { level: 4 })).not.toBeInTheDocument()

  // g1, g2, g3 and g7 count: three blunders and three mistakes by the user.
  expect(findings()).toEqual([
    'Your most common type of mistake: missed captures, 3 of your 6 blunders and mistakes.',
    'Not enough games yet to show a trend: 4 of the 20 analysed games it needs.',
  ])
  expect(screen.getByText('Not enough games yet to show a trend: 4 of the 20 analysed games it needs.')).toHaveClass(
    'finding-note',
  )
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  expect(tiles('Your analysed games in numbers')).toEqual([
    ['Games analysed', '4', 'of 7 imported'],
    // 3 blunders in 4 games is 0.75, shown with one decimal.
    ['Blunders per game', '0.8'],
    ['Games with a blunder', '2 of 4', '50%'],
    ['Blunders and mistakes', '6', '3 blunders, 3 mistakes'],
  ])

  expect(bars('Blunders and mistakes by type')).toEqual([
    ['Missed capture', '3', '50%', '1 blunder'],
    ['Missed mate', '1', '17%', '1 blunder'],
    ['Missed fork', '1', '17%', '1 blunder'],
    ['Other', '2', '33%', '1 blunder'],
  ])
  expect(
    region('What goes wrong most').getByText(
      'Share of your 6 blunders and mistakes. A move can count under more than one type. Inaccuracies are not counted.',
    ),
  ).toBeInTheDocument()

  // In the order of the game, not by size.
  expect(bars('Blunders and mistakes by move number')).toEqual([
    ['Moves 1 to 10', '3', '50%', '2 blunders'],
    ['Moves 11 to 20', '1', '17%', ''],
    ['Moves 21 to 30', '1', '17%', ''],
    ['Move 31 and later', '1', '17%', '1 blunder'],
  ])
  expect(segments('Blunders and mistakes by game phase')).toEqual([
    ['Opening', '2', '33%'],
    ['Middlegame', '2', '33%'],
    ['Endgame', '1', '17%'],
    ['Unknown', '1', '17%'],
  ])
  // Blunders only: one at 500 seconds, one at 30 seconds and one without a clock.
  expect(segments('Blunders by time left on the clock')).toEqual([
    ['Under 30 seconds left', '0', '0%'],
    // Whole percentages that add up to 100.
    ['30 seconds to 2 minutes left', '1', '34%'],
    ['More than 2 minutes left', '1', '33%'],
    ['No clock recorded', '1', '33%'],
  ])

  expect(bars('Blunders per game by time control')).toEqual([
    ['Bullet', '0.0 per game', '', '0 blunders in 1 game'],
    ['Blitz', '2.0 per game', '', '2 blunders in 1 game'],
    ['Rapid', '1.0 per game', '', '1 blunder in 1 game'],
    ['Unknown', '0.0 per game', '', '0 blunders in 1 game'],
  ])

  const trend = region('Over time')
  expect(
    trend.getByText(
      'Not enough games yet to show how this changes over time. That takes 20 analysed games: 16 more games to go.',
    ),
  ).toBeInTheDocument()
  expect(trend.queryByRole('table')).not.toBeInTheDocument()

  // The words of the Train view. What is due is part of the other groups, so it stands apart.
  expect(paragraphs('1 to review now, of your 4 drills.')).toHaveLength(1)
  expect(tiles('Your 4 drills')).toEqual([
    ['New', '1'],
    ['Still being learned', '2'],
    ['Well known', '1'],
  ])
  expect(
    region('Training').getByText('Every drill is in one of these three groups. 2 drills answered in the last 7 days.'),
  ).toBeInTheDocument()
  // Four answers with one slip, and one answer without. The kind never answered has no row.
  expect(bars('Right at the first try')).toEqual([
    ['Find a better move', '75%', '', '3 of 4 answers'],
    ['Spot the threat', '100%', '', '1 of 1 answer'],
  ])

  expect(
    screen.getByText(
      'Only your own moves in analysed games are counted. Left out: 1 game where your side is not known and 1 game that could not be analysed. Not analysed yet: 1 game.',
    ),
  ).toBeInTheDocument()
  expect(document.body.textContent).not.toMatch(/\u2014/)
})

/**
 * 25 analysed rapid games, one per day. The first ten hold two blunders
 * each, a hung piece and a missed capture, the others one hung piece.
 */
function twentyFiveGames(): StatsSource {
  const source = gamesWithBlunders(25, (n) => (n <= 10 ? 2 : 1))
  for (const flagged of source.mistakes) flagged.labels = [flagged.ply === 0 ? 'hung-piece' : 'missed-capture']
  return source
}

it('shows the trend once there are groups of games to compare', async () => {
  await seed(twentyFiveGames())
  await openProgress()

  // 20 blunders in games 1 to 10, 10 in games 16 to 25, all with 300 seconds left.
  expect(findings()).toEqual([
    'Your most common type of mistake: hung pieces, 25 of your 35 blunders and mistakes.',
    '35 of your 35 blunders came with more than 2 minutes on the clock. You have time to check.',
    'Blunders per game: 2.0 in your first 10 games, 1.0 in your latest 10.',
  ])
  expect(tiles('Your analysed games in numbers')).toEqual([
    ['Games analysed', '25'],
    // The two rates and no verdict.
    ['Blunders per game', '1.4', '2.0 in your first 10 games, 1.0 in your latest 10'],
    ['Games with a blunder', '25 of 25', '100%'],
    ['Blunders and mistakes', '35', '35 blunders, 0 mistakes'],
  ])
  expect(segments('Blunders by time left on the clock')).toEqual([
    ['Under 30 seconds left', '0', '0%'],
    ['30 seconds to 2 minutes left', '0', '0%'],
    ['More than 2 minutes left', '35', '100%'],
  ])
  // One time control only: nothing to compare.
  expect(screen.queryByRole('heading', { name: 'By time control' })).not.toBeInTheDocument()

  const trend = region('Over time')
  expect(
    trend.getByText('Your analysed games in the order you played them, in groups of 10. Each point is one group.'),
  ).toBeInTheDocument()
  const chart = within(trend.getByRole('region', { name: 'Blunders per game over time' }))
  expect(tableRows(chart.getByRole('table'))).toEqual([
    ['Games', 'Blunders per game'],
    ['Games 1 to 10', '2'],
    ['Games 11 to 20', '1'],
    ['Games 21 to 25', '1 (incomplete)'],
  ])
  // Three groups: all of them are in the table and there is nothing more to show.
  expect(trend.queryByRole('button', { name: 'Show all groups' })).not.toBeInTheDocument()
  expect(chart.getByText('The ring (Games 21 to 25) is a group that is not complete yet.')).toBeInTheDocument()
  expect(tableRows(trend.getByRole('table', { name: 'Most common types, per group' }))).toEqual([
    ['Games', 'Hung piece', 'Missed capture'],
    ['1 to 10', '10', '10'],
    ['11 to 20', '10', '0'],
    ['21 to 25 (so far)', '5', '0'],
  ])
})

it('gives the two rates when things got worse, and mentions games without a date', async () => {
  const source = gamesWithBlunders(21, (n) => (n <= 10 ? 1 : 3))
  source.games[20].playedAt = 0
  await seed(source)
  await openProgress()

  expect(findings()).toContain('Blunders per game: 1.0 in your first 10 games, 3.0 in your latest 10.')
  expect(tiles('Your analysed games in numbers')[1]).toEqual([
    'Blunders per game',
    '2.0',
    '1.0 in your first 10 games, 3.0 in your latest 10',
  ])
  expect(document.body.textContent).not.toMatch(/Better|Worse/)
  expect(region('Over time').getByText('1 game without a date is left out here.')).toBeInTheDocument()
})

it('says how many more games the chart needs', async () => {
  await seed(gamesWithBlunders(10, () => 1))
  await openProgress()
  expect(
    region('Over time').getByText(
      'Not enough games yet to show how this changes over time. That takes 20 analysed games: 10 more games to go.',
    ),
  ).toBeInTheDocument()
})

it('no longer shows the tallies by type on the Games view, and links to Progress from there', async () => {
  await seed(sevenGames())
  render(<TestApp />)
  const mistakes = within(await screen.findByRole('region', { name: 'Your mistakes' }))
  await mistakes.findByRole('table')
  expect(mistakes.queryByRole('heading', { name: 'What goes wrong most' })).not.toBeInTheDocument()
  expect(mistakes.queryByRole('list', { name: /^Mistakes by (type|game phase)/ })).not.toBeInTheDocument()
  expect(mistakes.getByRole('list', { name: 'Mistakes by severity' })).toBeInTheDocument()
  expect(mistakes.getByRole('heading', { name: 'Latest mistakes' })).toBeInTheDocument()

  fireEvent.click(mistakes.getByRole('link', { name: 'Progress' }))
  expect(window.location.hash).toBe('#progress')
  expect(await screen.findByRole('heading', { name: 'What goes wrong most', level: 2 })).toBeInTheDocument()
})

it('reads nothing while hidden and takes in an analysis that finished meanwhile', async () => {
  const reads = vi.spyOn(GameStore.prototype, 'readStatsRecords')
  const { game: played } = scandinavian()
  await withStore((store) => store.addGames([{ ...played, id: 'plain', moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#', userColor: 'black' }]))
  await openProgress(<TestApp createEngine={async () => fakeEngine(scholarsMateScript)} />)
  expect(paragraphs(/^Your game is not analysed yet\./)).toHaveLength(1)
  expect(reads).toHaveBeenCalledTimes(1)

  const nav = within(screen.getByRole('navigation', { name: 'Views' }))
  fireEvent.click(nav.getByRole('link', { name: 'Games' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start analysis' }))
  await screen.findByText('Analysis finished. 1 game analysed.')
  await new Promise((resolve) => setTimeout(resolve, 20))
  // The analysis changed the data, but nobody is looking at Progress.
  expect(reads).toHaveBeenCalledTimes(1)

  fireEvent.click(nav.getByRole('link', { name: 'Progress' }))
  await vi.waitFor(() => expect(tiles('Your analysed games in numbers')[0]).toEqual(['Games analysed', '1']))
  expect(tiles('Your analysed games in numbers')[3]).toEqual(['Blunders and mistakes', '1', '1 blunder, 0 mistakes'])
  // Opening it reads again. A change that is reported just then may add one more read.
  expect(reads.mock.calls.length).toBeGreaterThanOrEqual(2)
})

it('shows a saved training answer the next time Progress is opened', async () => {
  const { game: played, analysis: found, mistakes } = scandinavian()
  const first = 'find-better-move:scandi01:20'
  await withStore(async (store) => {
    await store.addGames([played])
    await store.saveAnalysis(found, played.playedAt, mistakes)
    await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
    await syncCards(store)
    // One card was answered wrongly two days ago and is due, so it opens the session.
    const answered = (await store.getCard(first)) as ReviewCard
    await store.putCards([
      { ...answered, reviews: 1, lapses: 1, intervalDays: 1, lastReviewedAt: Date.now() - 2 * DAY_MS, dueAt: Date.now() - DAY_MS },
    ])
  })
  await openProgress()
  expect(paragraphs('1 to review now, of your 5 drills.')).toHaveLength(1)
  expect(tiles('Your 5 drills')).toEqual([
    ['New', '4'],
    ['Still being learned', '1'],
    ['Well known', '0'],
  ])
  expect(paragraphs('No first try was right so far.')).toHaveLength(1)

  const nav = within(screen.getByRole('navigation', { name: 'Views' }))
  fireEvent.click(nav.getByRole('link', { name: 'Train' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start training' }))
  await screen.findByText(/^Drill 1 of \d+$/)
  fireEvent.change(screen.getByLabelText('Your move'), { target: { value: 'O-O-O' } })
  fireEvent.click(screen.getByRole('button', { name: 'Play move' }))
  await screen.findByText('Correct.')
  await vi.waitFor(async () => expect(await withStore((store) => store.getCard(first))).toMatchObject({ reviews: 2 }))

  fireEvent.click(nav.getByRole('link', { name: 'Progress' }))
  await vi.waitFor(() => expect(paragraphs('0 to review now, of your 5 drills.')).toHaveLength(1))
  expect(tiles('Your 5 drills')[1]).toEqual(['Still being learned', '1'])
  // Two answers on that card now, one of them right.
  expect(bars('Right at the first try')).toEqual([['Find a better move', '50%', '', '1 of 2 answers']])
})

/** The Progress screen alone, on a store of its own. */
async function renderView(props: Partial<Parameters<typeof ProgressView>[0]> = {}) {
  const store = await GameStore.open()
  const element = (over: Partial<Parameters<typeof ProgressView>[0]> = {}) => (
    <ProgressView store={store} active revision={0} refreshIntervalMs={0} onShowView={() => {}} {...props} {...over} />
  )
  const view = render(element())
  return { store, rerender: (over: Partial<Parameters<typeof ProgressView>[0]>) => view.rerender(element(over)), view }
}

it('shows a loading state first, then keeps the numbers on the screen during a refresh', async () => {
  await seed(gamesWithBlunders(2, () => 1))
  const { store, rerender, view } = await renderView()
  expect(screen.getByRole('status')).toHaveTextContent('Loading your numbers…')
  await vi.waitFor(() => expect(blunders()).toBe(2))
  expect(screen.queryByText('Loading your numbers…')).not.toBeInTheDocument()

  // A third game arrives. The read that follows is held open.
  await store.addGames([game('later', { playedAt: 9 * DAY_MS })])
  await store.saveAnalysis(analysis('later'), 9 * DAY_MS, [mistake('later', 0), mistake('later', 2)])
  const real = store.readStatsRecords.bind(store)
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const reads = vi.spyOn(store, 'readStatsRecords').mockImplementation(async () => {
    await gate
    return real()
  })
  rerender({ revision: 1 })
  await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1))
  expect(blunders()).toBe(2)
  expect(screen.queryByText('Loading your numbers…')).not.toBeInTheDocument()
  expect(view.container.firstElementChild).toHaveAttribute('aria-busy', 'true')

  release()
  await vi.waitFor(() => expect(blunders()).toBe(4))
  expect(view.container.firstElementChild).toHaveAttribute('aria-busy', 'false')
  store.close()
})

it('does not read on a change while it is hidden, and reads when it is shown', async () => {
  await seed(gamesWithBlunders(2, () => 1))
  const reads = vi.spyOn(GameStore.prototype, 'readStatsRecords')
  const { store, rerender } = await renderView({ active: false })
  rerender({ active: false, revision: 1 })
  rerender({ active: false, revision: 2 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(reads).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toHaveTextContent('Loading your numbers…')

  rerender({ active: true, revision: 2 })
  await vi.waitFor(() => expect(blunders()).toBe(2))
  expect(reads).toHaveBeenCalledTimes(1)
  store.close()
})

it('holds back the reads that follow changes while it is shown', async () => {
  await seed(gamesWithBlunders(2, () => 1))
  const reads = vi.spyOn(GameStore.prototype, 'readStatsRecords')
  const { store, rerender } = await renderView({ refreshIntervalMs: 60_000 })
  await vi.waitFor(() => expect(blunders()).toBe(2))
  for (let revision = 1; revision <= 5; revision++) rerender({ refreshIntervalMs: 60_000, revision })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(reads).toHaveBeenCalledTimes(1)
  store.close()
})

it('works under StrictMode, which mounts everything twice', async () => {
  await seed(gamesWithBlunders(2, () => 1))
  window.location.hash = '#progress'
  render(
    <StrictMode>
      <TestApp />
    </StrictMode>,
  )
  await vi.waitFor(() => expect(blunders()).toBe(2))
  // The read of the first mount is dropped, and the screen does not stay marked as busy.
  await vi.waitFor(() => expect(document.querySelector('.progress')).toHaveAttribute('aria-busy', 'false'))
})

it('says so when storage cannot be read, and keeps earlier numbers', async () => {
  await seed(gamesWithBlunders(2, () => 1))
  const { store, rerender } = await renderView()
  await vi.waitFor(() => expect(blunders()).toBe(2))
  vi.spyOn(store, 'readStatsRecords').mockRejectedValue(new Error('storage'))
  rerender({ revision: 1 })
  expect(await screen.findByRole('alert')).toHaveTextContent("Your numbers could not be read from this browser's storage.")
  expect(blunders()).toBe(2)

  // Storage works again and has one more game: the button reads again without any other change.
  vi.restoreAllMocks()
  await store.addGames([game('later', { playedAt: 9 * DAY_MS })])
  await store.saveAnalysis(analysis('later'), 9 * DAY_MS, [mistake('later', 0)])
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
  await vi.waitFor(() => expect(blunders()).toBe(3))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  store.close()
})

it('says nothing about types while they are still being worked out', async () => {
  await seed(sevenGames())
  const { store, rerender } = await renderView({ typesPending: true })
  await vi.waitFor(() => expect(blunders()).toBe(3))
  expect(findings()).toEqual(['Not enough games yet to show a trend: 4 of the 20 analysed games it needs.'])
  expect(region('What goes wrong most').getByRole('status')).toHaveTextContent(/^Working out mistake types…$/)
  expect(screen.queryByRole('region', { name: 'Blunders and mistakes by type' })).not.toBeInTheDocument()
  // A mistake without its phase would count as "Unknown", so that chart waits too.
  expect(region('When it happens').getByRole('status')).toHaveTextContent(/^Working out mistake types…$/)
  expect(screen.queryByRole('region', { name: 'Blunders and mistakes by game phase' })).not.toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Blunders and mistakes by move number' })).toBeInTheDocument()

  rerender({ typesPending: false })
  await vi.waitFor(() => expect(findings()).toHaveLength(2))
  expect(findings()[0]).toBe('Your most common type of mistake: missed captures, 3 of your 6 blunders and mistakes.')
  expect(bars('Blunders and mistakes by type')[0]).toEqual(['Missed capture', '3', '50%', '1 blunder'])
  expect(segments('Blunders and mistakes by game phase')[0]).toEqual(['Opening', '2', '33%'])
  store.close()
})

/** A store whose reads take their data when they start and hand it over when they are let go. */
async function heldReads(old: number) {
  await seed(sevenGames())
  const store = await GameStore.open()
  const real = store.readStatsRecords.bind(store)
  const release: (() => void)[] = []
  vi.spyOn(store, 'readStatsRecords').mockImplementation(async () => {
    const early = release.length < old
    const gate = new Promise<void>((resolve) => release.push(resolve))
    const records = await real()
    await gate
    // The first reads find the mistakes as they were stored before their types were known.
    return early ? { ...records, mistakes: records.mistakes.map((each) => ({ ...each, labels: [] })) } : records
  })
  return { store, release }
}

const typeChart = () => screen.queryByRole('region', { name: 'Blunders and mistakes by type' })

it('reads again at once when the types are worked out, and keeps the charts by type back until then', async () => {
  const { store, release } = await heldReads(1)
  // The interval is long: the read after the update must not wait for it.
  const element = (typesPending: boolean, revision: number) => (
    <ProgressView store={store} active revision={revision} typesPending={typesPending} refreshIntervalMs={60_000} onShowView={() => {}} />
  )
  const view = render(element(true, 0))
  await vi.waitFor(() => expect(release).toHaveLength(1))
  release[0]()
  await vi.waitFor(() => expect(blunders()).toBe(3))

  view.rerender(element(false, 1))
  expect(typeChart()).not.toBeInTheDocument()
  expect(region('What goes wrong most').getByRole('status')).toHaveTextContent('Working out mistake types…')
  await vi.waitFor(() => expect(release).toHaveLength(2))
  expect(typeChart()).not.toBeInTheDocument()
  release[1]()
  await vi.waitFor(() => expect(typeChart()).toBeInTheDocument())
  expect(bars('Blunders and mistakes by type')[0]).toEqual(['Missed capture', '3', '50%', '1 blunder'])
  store.close()
})

it('does not trust a read that began before the types were worked out and ended after', async () => {
  const { store, release } = await heldReads(1)
  const element = (typesPending: boolean) => (
    <ProgressView store={store} active revision={0} typesPending={typesPending} refreshIntervalMs={0} onShowView={() => {}} />
  )
  const view = render(element(true))
  await vi.waitFor(() => expect(release).toHaveLength(1))
  view.rerender(element(false))
  release[0]()
  await vi.waitFor(() => expect(blunders()).toBe(3))
  expect(typeChart()).not.toBeInTheDocument()
  await vi.waitFor(() => expect(release).toHaveLength(2))
  release[1]()
  await vi.waitFor(() => expect(typeChart()).toBeInTheDocument())
  expect(bars('Blunders and mistakes by type')[0]).toEqual(['Missed capture', '3', '50%', '1 blunder'])
  store.close()
})

it('says so when another try fails too, and gives the focus to the heading when one works', async () => {
  await seed(gamesWithBlunders(2, () => 1))
  const { store, rerender } = await renderView()
  await vi.waitFor(() => expect(blunders()).toBe(2))
  let fail!: () => void
  const reads = vi
    .spyOn(store, 'readStatsRecords')
    .mockImplementation(() => new Promise((_resolve, reject) => (fail = () => reject(new Error('storage')))))
  rerender({ revision: 1 })
  await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1))
  fail()
  const button = within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' })

  for (const [number, words] of [[2, 'Tried again 1 time.'], [3, 'Tried again 2 times.']] as const) {
    button.focus()
    fireEvent.click(button)
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(number))
    expect(screen.getByRole('alert')).toHaveTextContent('Trying again...')
    fail()
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(words))
    expect(screen.getByRole('alert')).toHaveTextContent('Your numbers still cannot be read.')
    expect(button).toHaveFocus()
  }

  reads.mockRestore()
  fireEvent.click(button)
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(screen.getByRole('heading', { name: 'Progress' })).toHaveFocus()
  store.close()
})

it('draws no conclusion from one blunder of difference', async () => {
  // 21 blunders in games 1 to 10 and 20 in games 11 to 20.
  await seed(gamesWithBlunders(20, (n) => (n === 1 ? 3 : 2)))
  await openProgress()

  expect(findings()).toContain('Blunders per game: 2.1 in your first 10 games, 2.0 in your latest 10.')
  const tile = screen.getByText('Blunders per game', { selector: 'dt' }).parentElement as HTMLElement
  expect(Array.from(tile.children, (line) => line.textContent)).toEqual([
    'Blunders per game',
    '2.1',
    '2.1 in your first 10 games, 2.0 in your latest 10',
  ])
  // No verdict in words, in colour or as an arrow.
  expect(tile.querySelector('.chart-tile-direction, svg')).toBeNull()
  expect(document.body.textContent).not.toMatch(/Better|Worse|\bdown\b|\bup\b/)
})

it('shows no line and no table over time before there are two full groups', async () => {
  // 18 games: one full group and a partial one, and the second has more blunders.
  await seed(gamesWithBlunders(18, (n) => (n <= 10 ? 1 : 3)))
  await openProgress()

  expect(findings()).toContain('Not enough games yet to show a trend: 18 of the 20 analysed games it needs.')
  const trend = region('Over time')
  expect(
    trend.getByText(
      'Not enough games yet to show how this changes over time. That takes 20 analysed games: 2 more games to go.',
    ),
  ).toBeInTheDocument()
  expect(trend.queryByRole('region', { name: 'Blunders per game over time' })).not.toBeInTheDocument()
  expect(trend.queryByRole('table')).not.toBeInTheDocument()
  expect(trend.queryByRole('heading', { level: 3 })).not.toBeInTheDocument()
  expect(tiles('Your analysed games in numbers')[1]).toEqual(['Blunders per game', '1.9'])
})

it('does not say that most blunders came with time left when most have no clock', async () => {
  // 25 blunders, 5 of them with a clock, all five with plenty of time.
  const source = gamesWithBlunders(25, () => 1)
  source.mistakes.forEach((flagged, index) => {
    if (index >= 5) flagged.clockSeconds = undefined
  })
  await seed(source)
  await openProgress()

  // The headline counts the blunders with a clock and says so.
  expect(findings()).toContain(
    '5 of your 5 blunders with a recorded clock came with more than 2 minutes on the clock. You have time to check.',
  )
  expect(segments('Blunders by time left on the clock')).toEqual([
    ['Under 30 seconds left', '0', '0%'],
    ['30 seconds to 2 minutes left', '0', '0%'],
    ['More than 2 minutes left', '5', '20%'],
    ['No clock recorded', '20', '80%'],
  ])
  expect(region('When it happens').queryByText(/most of your blunders/i)).not.toBeInTheDocument()
})

it('shows the latest six groups of the table, and all of them on request', async () => {
  const source = gamesWithBlunders(85, () => 1)
  for (const flagged of source.mistakes) flagged.labels = ['hung-piece']
  await seed(source)
  await openProgress()

  const trend = region('Over time')
  const groups = () => tableRows(trend.getByRole('table', { name: 'Most common types, per group' })).slice(1)
  expect(groups()).toEqual([
    ['31 to 40', '10'],
    ['41 to 50', '10'],
    ['51 to 60', '10'],
    ['61 to 70', '10'],
    ['71 to 80', '10'],
    ['81 to 85 (so far)', '5'],
  ])
  expect(trend.getByText(/The latest 6 of 9 groups\.$/)).toBeInTheDocument()
  // The chart keeps every group.
  const chart = within(trend.getByRole('region', { name: 'Blunders per game over time' }))
  expect(tableRows(chart.getByRole('table'))).toHaveLength(10)

  const button = trend.getByRole('button', { name: 'Show all groups' })
  expect(button).toHaveAttribute('aria-expanded', 'false')
  button.focus()
  fireEvent.click(button)
  expect(groups()).toHaveLength(9)
  expect(groups()[0]).toEqual(['1 to 10', '10'])
  expect(button).toHaveAttribute('aria-expanded', 'true')
  expect(button).toHaveTextContent('Show the latest 6 groups')
  expect(button).toHaveFocus()
  expect(document.getElementById(button.getAttribute('aria-controls') ?? '')).toContainElement(
    trend.getByRole('table', { name: 'Most common types, per group' }),
  )

  fireEvent.click(button)
  expect(groups()).toHaveLength(6)
  expect(button).toHaveFocus()
})

it('never rounds a share of games to 0% or 100% when it is neither', async () => {
  const one = gamesWithBlunders(300, (n) => (n === 1 ? 1 : 0))
  await seed(one)
  const first = await openProgress()
  expect(tiles('Your analysed games in numbers')[2]).toEqual(['Games with a blunder', '1 of 300', '<1%'])
  first.unmount()

  globalThis.indexedDB = new IDBFactory()
  await seed(gamesWithBlunders(300, (n) => (n === 1 ? 0 : 1)))
  await openProgress()
  expect(tiles('Your analysed games in numbers')[2]).toEqual(['Games with a blunder', '299 of 300', '>99%'])
})

it('draws the first-try rates against 100 percent', async () => {
  await seed(sevenGames(), fourCards())
  await openProgress()
  const fills = Array.from(
    screen.getByRole('region', { name: 'Right at the first try' }).querySelectorAll<HTMLElement>('.chart-bar-fill'),
    (fill) => fill.style.width,
  )
  // 75% and 100%: the bar of the smaller one is three quarters of the width, not of the larger one.
  expect(fills).toEqual(['75%', '100%'])
})

it('says that an analysis is running, with nothing analysed yet and with some games done', async () => {
  await seed({ games: [game('a'), game('b', { playedAt: 2 * DAY_MS }), game('c', { playedAt: 3 * DAY_MS })], analyses: [], mistakes: [] })
  const { store, rerender } = await renderView({ analysing: true })
  await vi.waitFor(() => expect(screen.queryByText('Loading your numbers…')).not.toBeInTheDocument())
  expect(screen.getByRole('status')).toHaveTextContent(
    /^Analysis is running: 0 of 3 games so far\. Your numbers appear here as games are finished\.$/,
  )
  expect(document.body.textContent).not.toMatch(/Start the analysis/)

  await store.saveAnalysis(analysis('a'), DAY_MS, [mistake('a', 0)])
  rerender({ analysing: true, revision: 1 })
  await vi.waitFor(() => expect(blunders()).toBe(1))
  expect(within(screen.getByRole('region', { name: 'Progress' })).getByRole('status')).toHaveTextContent(
    /^Analysis is running: 1 of 3 games so far\. These numbers will change\.$/,
  )

  // Stopped or finished: the line goes, the element that announces it stays.
  rerender({ analysing: false, revision: 1 })
  expect(within(screen.getByRole('region', { name: 'Progress' })).getByRole('status')).toBeEmptyDOMElement()
  store.close()
})

it('mentions a running analysis when Progress is opened from the app', async () => {
  const { game: played } = scandinavian()
  await withStore((store) => store.addGames([played, { ...played, id: 'second' }]))
  render(<TestApp createEngine={async () => hangingEngine()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Start analysis' }))
  await screen.findByRole('progressbar', { name: 'Analysis progress' })

  fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('link', { name: 'Progress' }))
  await vi.waitFor(() =>
    expect(paragraphs(/^Analysis is running: 0 of 2 games so far\. Your numbers appear here as games are finished\.$/)).toHaveLength(1),
  )
  expect(document.body.textContent).not.toMatch(/None of your 2 games is analysed yet/)
})

it('says when games are due to be checked again, before and during the check', async () => {
  const { game: played, analysis: stored, mistakes } = scandinavian()
  await withStore(async (store) => {
    await store.addGames([played])
    await store.saveAnalysis(stored, played.playedAt, mistakes)
    await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
  })
  await ageAnalyses()
  await openProgress(<TestApp createEngine={async () => hangingEngine()} />)
  const status = () => within(screen.getByRole('region', { name: 'Progress' })).getByRole('status')
  expect(status()).toHaveTextContent(
    /^1 game is due to be checked again, so these numbers can still change\. Start the analysis on Games\.$/,
  )

  fireEvent.click(within(status()).getByRole('link', { name: 'Games' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start analysis' }))
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('link', { name: 'Progress' }))
  await vi.waitFor(() =>
    expect(status()).toHaveTextContent(
      /^Your games are being checked again\. These numbers can still change\.$/,
    ),
  )
})
