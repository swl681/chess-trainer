import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { DETAILS_SETTING, DETAILS_VERSION } from './lib/analysis/backfill'
import { buildBackup, parseBackup } from './lib/backup'
import { lichessGame, lichessServer } from './lib/__fixtures__/lichess'
import { toStoredGame } from './lib/lichess'
import { ASKED_SETTING } from './lib/keepData'
import { BACKUP_SETTING, GameStore } from './lib/store'
import { syncCards } from './lib/training/cardSync'
import { scandinavian } from './lib/training/drillFixtures'

const CARD = 'find-better-move:scandi01:20'
const FIXTURE = scandinavian()

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  window.location.hash = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function withStore<T>(action: (store: GameStore) => Promise<T>): Promise<T> {
  const store = await GameStore.open()
  try {
    return await action(store)
  } finally {
    store.close()
  }
}

/** Stores one analysed game of the player "White" with 5 drills, some of them answered. */
async function seed({ answered = 1, cards = true, name = 'White' } = {}) {
  await withStore(async (store) => {
    await store.addGames([{ ...FIXTURE.game, white: { name }, importedFor: 'white' }])
    await store.saveAnalysis(FIXTURE.analysis, FIXTURE.game.playedAt, FIXTURE.mistakes)
    await store.setSetting(DETAILS_SETTING, DETAILS_VERSION)
    await store.setSetting('username', 'White')
    if (!cards) return
    await syncCards(store)
    const all = (await store.listCards()).sort((a, b) => Number(b.id === CARD) - Number(a.id === CARD))
    await store.putCards(all.slice(0, answered).map((card) => ({ ...card, reviews: 4, streak: 1, lastReviewedAt: 5 })))
  })
}

async function backupText(): Promise<string> {
  return withStore(async (store) => buildBackup(await store.readBackupRecords(), 1_700_000_000_000).text)
}

const data = async () => within(await screen.findByRole('region', { name: 'Your data' }))

async function chooseBackup(text: string) {
  const input = (await data()).getByLabelText('Restore a backup')
  await vi.waitFor(() => expect(input).toBeEnabled())
  fireEvent.change(input, { target: { files: [new File([text], 'backup.json')] } })
}

async function saveBackup() {
  const button = (await data()).getByRole('button', { name: 'Save a backup' })
  await vi.waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

/** Catches downloads, which jsdom cannot do. */
function catchDownloads() {
  const files: { name: string; blob: Blob }[] = []
  let blob: Blob
  vi.spyOn(URL, 'createObjectURL').mockImplementation((object) => {
    blob = object as Blob
    return 'blob:test'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    files.push({ name: this.download, blob })
  })
  return files
}

// jsdom has neither of these, and `spyOn` needs something to replace.
URL.createObjectURL ??= () => ''
URL.revokeObjectURL ??= () => {}

const PGN = '[White "Ann"]\n[Black "Bob"]\n\n1. e4 e5 1-0\n\n[White "Cid"]\n[Black "Ann"]\n\n1. d4 d5 0-1'

async function upload(name: string) {
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: name } })
  fireEvent.change(screen.getByLabelText('Or upload PGN files'), { target: { files: [new File([PGN], 'games.pgn')] } })
}

it('warns when the side is unknown in uploaded games and puts it right on a second upload', async () => {
  render(<App createEngine={vi.fn()} />)
  await upload('')
  expect(
    await screen.findByText(
      'No username was typed in, so the app does not know which side you played in 2 games. To get drills from them, type your name as it appears in the file and upload the file again.',
    ),
  ).toBeInTheDocument()
  expect(await (await data()).findByText('Uploaded games, your side not known: 2 games')).toBeInTheDocument()

  await upload('cid')
  expect(
    await screen.findByText(/^The name "cid" matches neither player in 1 game, so the app does not know/),
  ).toBeInTheDocument()
  expect(screen.getByText('Added 0 games. 2 games already imported. Your side is now known in 1 game.')).toBeInTheDocument()

  await upload('Ann')
  expect(await (await data()).findByText('Ann: 1 game')).toBeInTheDocument()
  expect((await data()).getByText('Cid: 1 game')).toBeInTheDocument()
  expect(screen.queryByText(/does not know which side/)).not.toBeInTheDocument()
})

it('saves a backup, says when, and stops asking for one', async () => {
  await seed({ answered: 5 })
  const files = catchDownloads()
  render(<App createEngine={vi.fn()} />)
  expect(
    await screen.findByText('No backup made yet. You have practised 5 drills, so now is a good time for one.'),
  ).toBeInTheDocument()

  await saveBackup()
  expect(await screen.findByText(/^Backup made: chess-trainer-backup-\d{4}-\d\d-\d\d\.json\./)).toBeInTheDocument()
  expect((await data()).getByText(`Last backup: ${new Date().toLocaleDateString()}.`)).toBeInTheDocument()
  expect(files).toHaveLength(1)

  // The file brings the progress into an empty browser.
  const text = await files[0].blob.text()
  globalThis.indexedDB = new IDBFactory()
  await withStore(async (store) => {
    await store.restore(parseBackup(text))
    expect(await store.getCard(CARD)).toMatchObject({ reviews: 4 })
  })
})

it('asks for no backup while there is little to lose', async () => {
  await seed({ answered: 1 })
  render(<App createEngine={vi.fn()} />)
  expect(await screen.findByText('No backup made yet.')).toBeInTheDocument()
})

/** A phone that can share files, with the given share sheet. */
function stubShareSheet(share: () => Promise<void>, isActive = () => true) {
  const calls = vi.fn(share)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal(
    'navigator',
    Object.assign(Object.create(navigator), {
      share: calls,
      canShare: () => true,
      userActivation: {
        get isActive() {
          return isActive()
        },
      },
    }),
  )
  return calls
}

it('uses the share sheet on a phone, and a closed one does not count as a backup', async () => {
  await seed()
  const files = catchDownloads()
  const share = stubShareSheet(async () => {
    throw new DOMException('Closed', 'AbortError')
  })
  render(<App createEngine={vi.fn()} />)
  await saveBackup()
  expect(await screen.findByText('The backup was not saved.')).toBeInTheDocument()
  expect(share).toHaveBeenCalledTimes(1)
  expect(files).toHaveLength(0)
  expect(await withStore((store) => store.getSetting(BACKUP_SETTING))).toBeUndefined()

  fireEvent.click((await data()).getByRole('button', { name: 'Download it' }))
  expect(await screen.findByText(/^Backup made/)).toBeInTheDocument()
  expect(files).toHaveLength(1)
})

it('asks for another tap when the share sheet may no longer open', async () => {
  await seed()
  let active = false
  const share = stubShareSheet(
    async () => {},
    () => active,
  )
  render(<App createEngine={vi.fn()} />)
  await saveBackup()
  expect(await screen.findByText('Your backup is ready.')).toBeInTheDocument()
  expect(share).not.toHaveBeenCalled()
  active = true
  fireEvent.click((await data()).getByRole('button', { name: 'Share the backup' }))
  expect(await screen.findByText(/^Backup made/)).toBeInTheDocument()
  expect(share).toHaveBeenCalledTimes(1)
})

it('downloads when the share sheet refuses the file', async () => {
  await seed()
  const files = catchDownloads()
  stubShareSheet(async () => {
    throw new DOMException('Permission denied', 'NotAllowedError')
  })
  render(<App createEngine={vi.fn()} />)
  await saveBackup()
  expect(await screen.findByText(/^Backup made/)).toBeInTheDocument()
  expect(files).toHaveLength(1)
})

it('restores a backup into an empty browser and shows names as plain text', async () => {
  await seed({ name: '<img src=x>' })
  const text = await backupText()
  globalThis.indexedDB = new IDBFactory()

  const view = render(<App createEngine={vi.fn()} />)
  await chooseBackup(text)
  expect(
    await screen.findByText('Backup restored. 1 game added. Progress on 1 drill taken from the backup.'),
  ).toBeInTheDocument()
  expect(await screen.findByLabelText('Lichess username')).toHaveValue('White')
  expect(view.container.querySelector('img')).toBeNull()

  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  const counts = within(await screen.findByRole('list', { name: 'Your drills' })).getAllByRole('listitem')
  expect(counts.map((item) => item.textContent)).toContain('1 still being learned')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(await withStore((store) => store.getCard(CARD))).toMatchObject({ reviews: 4 })
})

it('works out the types of restored mistakes whose labels are not up to date', async () => {
  await seed()
  const file = JSON.parse(await backupText())
  delete file.settings.detailsVersion
  for (const mistake of file.games[0].mistakes) mistake.labels = []
  globalThis.indexedDB = new IDBFactory()

  // As in a browser, one run waits for the one before it.
  let last: Promise<unknown> = Promise.resolve()
  const request = (_name: string, _options: object, run: () => Promise<unknown>) => (last = last.then(run))
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: { request } }))
  // The check for old mistakes at the start has found none, and is slow to end.
  const original = GameStore.prototype.setSetting
  vi.spyOn(GameStore.prototype, 'setSetting').mockImplementationOnce(async function (this: GameStore, key, value) {
    expect(key).toBe(DETAILS_SETTING)
    await new Promise((resolve) => setTimeout(resolve, 100))
    return original.call(this, key, value)
  })
  render(<App createEngine={vi.fn()} />)
  await chooseBackup(JSON.stringify(file))
  await screen.findByText(/^Backup restored/)
  const typesDone = async () => {
    const [labels, version] = await withStore(async (store) => [
      (await store.listMistakes()).flatMap((mistake) => mistake.labels),
      await store.getSetting(DETAILS_SETTING),
    ])
    expect(labels).toContain('hung-piece')
    expect(version).toBe(DETAILS_VERSION)
  }
  await vi.waitFor(typesDone, { timeout: 4000 })
})

it('refuses a wrong file with a clear message and changes nothing', async () => {
  await seed()
  render(<App createEngine={vi.fn()} />)
  await chooseBackup('<script>alert(1)</script>')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This file is not a backup of this app, or it is not complete. Nothing was changed.',
  )
  expect(await withStore((store) => store.countGames())).toBe(1)
})

it('does not let a card sync under way write new cards over restored ones', async () => {
  await seed()
  const text = await backupText()
  globalThis.indexedDB = new IDBFactory()
  await seed({ cards: false })

  // The sync has found that the cards are missing and is about to write them.
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const original = GameStore.prototype.changeGameCards
  const put = vi.spyOn(GameStore.prototype, 'changeGameCards').mockImplementationOnce(async function (this: GameStore, ...args) {
    await gate
    return original.apply(this, args)
  })
  render(<App createEngine={vi.fn()} />)
  fireEvent.click(await screen.findByRole('link', { name: 'Train' }))
  await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  await chooseBackup(text)
  await new Promise((resolve) => setTimeout(resolve, 100))
  release()
  await screen.findByText(/^Backup restored/)
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(await withStore((store) => store.getCard(CARD))).toMatchObject({ reviews: 4 })
})

it('removes the games of a wrong username after a question', async () => {
  await seed()
  render(<App createEngine={vi.fn()} />)
  const remove = await (await data()).findByRole('button', { name: 'Remove White' })
  fireEvent.click(remove)
  const question = screen.getByText(/^Remove 1 game of White\?/)
  expect(question).toHaveTextContent(
    'Remove 1 game of White? The analysis of these games goes too, with 5 drills and your progress on 1 of them. This cannot be undone. Save a backup first if you may want them back.',
  )
  expect(question).toHaveFocus()

  fireEvent.keyDown(question, { key: 'Escape' })
  expect(screen.queryByText(/^Remove 1 game of White\?/)).not.toBeInTheDocument()
  expect(remove).toHaveFocus()
  expect(await withStore((store) => store.countGames())).toBe(1)

  fireEvent.click(remove)
  fireEvent.click(screen.getByRole('button', { name: 'Remove 1 game' }))
  expect(await screen.findByText('1 game removed.')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Your data' })).toHaveFocus()
  expect(await screen.findByLabelText('Lichess username')).toHaveValue('')
  expect(screen.getByText('No games yet. Import some to get started.')).toBeInTheDocument()
  expect(await withStore((store) => store.listKeys())).toMatchObject({ games: [], analysed: [], mistakes: [], cards: [] })
  expect(await withStore((store) => store.getSetting('username'))).toBeUndefined()
})

it('says which games stay with the other player when one player is removed', async () => {
  const players = { white: { user: { name: 'Foe', id: 'foe' } }, black: { user: { name: 'Me', id: 'me' } } }
  await withStore(async (store) => {
    const save = (name: string, id: string, createdAt: number) =>
      store.addGames([toStoredGame(lichessGame({ id, createdAt: 1_700_000_000_000 + createdAt, players }), name)!])
    await save('Foe', 'shared01', 200)
    await save('Foe', 'foesown1', 900)
    await save('Me', 'myown001', 100)
    await save('Me', 'myown002', 300)
  })
  render(<App createEngine={vi.fn()} />)
  fireEvent.click(await (await data()).findByRole('button', { name: 'Remove Foe' }))
  expect(screen.getByText(/^Remove 2 games of Foe\?/)).toHaveTextContent(
    'goes too. 1 game against another player stored here will stay as a game of that player, to be analysed again. This cannot be undone.',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Remove 1 game' }))
  expect(await screen.findByText('1 game removed. 1 game kept for the other player.')).toBeInTheDocument()
  expect(await (await data()).findByText('Me: 3 games')).toBeInTheDocument()
})

it('says calmly that a gap could not be fetched, after importing the new games', async () => {
  await withStore(async (store) => {
    await store.addGames([toStoredGame(lichessGame({ id: 'before01', createdAt: 1_700_000_001000 }), 'TestUser')!])
    const later = toStoredGame(lichessGame({ id: 'after001', createdAt: 1_700_000_005000 }), 'TestUser')!
    await store.restore({ exportedAt: 1, settings: {}, games: [{ game: later, mistakes: [], cards: [] }] })
  })
  const newer = lichessServer([lichessGame({ id: 'newest01', createdAt: 1_700_000_009000 })])
  vi.stubGlobal('fetch', async (url: string) => (url.includes('until=') ? new Response('', { status: 429 }) : newer(url)))
  render(<App createEngine={vi.fn()} />)
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: 'TestUser' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Import new games' }))
  expect(
    await screen.findByText('Added 1 game. Some earlier games could not be checked now. The next import tries again.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('says nothing about drills when there are none', async () => {
  render(<App createEngine={vi.fn()} />)
  await upload('')
  fireEvent.click(await (await data()).findByRole('button', { name: 'Remove Uploaded games, your side not known' }))
  expect(screen.getByText(/^Remove 2 games without a known side\?/)).toHaveTextContent(
    'Remove 2 games without a known side? The analysis of these games goes too. This cannot be undone.',
  )
})

it('allows a removal but no restore during a session, and an answer does not bring a removed drill back', async () => {
  await seed()
  window.location.hash = '#train'
  render(<App createEngine={vi.fn()} answerGuardMs={0} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Start training' }))
  await screen.findByText(/^Drill 1 of \d+$/)

  fireEvent.click(screen.getByRole('link', { name: 'Games' }))
  expect((await data()).getByLabelText('Restore a backup')).toBeDisabled()
  expect((await data()).getByText('You can restore a backup when your training session has ended.')).toBeInTheDocument()
  fireEvent.click(await (await data()).findByRole('button', { name: 'Remove White' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove 1 game' }))
  await screen.findByText('1 game removed.')

  fireEvent.click(screen.getByRole('link', { name: 'Train' }))
  fireEvent.change(screen.getByLabelText('Your move'), { target: { value: 'O-O-O' } })
  fireEvent.click(screen.getByRole('button', { name: 'Play move' }))
  await screen.findByRole('button', { name: 'Next' })
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(await withStore((store) => store.countCards())).toBe(0)
})

it('asks the browser to keep the data after an import, once', async () => {
  const persist = vi.fn(async () => false)
  vi.stubGlobal(
    'navigator',
    Object.assign(Object.create(navigator), { storage: { persist, persisted: async () => false } }),
  )
  vi.stubGlobal('fetch', lichessServer([lichessGame()]))
  render(<App createEngine={vi.fn()} />)
  fireEvent.change(await screen.findByLabelText('Lichess username'), { target: { value: 'TestUser' } })
  expect(persist).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Import from Lichess' }))
  await screen.findByText('Added 1 game. You have reached the start of your Lichess history.')
  await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1))

  fireEvent.click(await screen.findByRole('button', { name: 'Import new games' }))
  await screen.findByText('No new games.')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(persist).toHaveBeenCalledTimes(1)
  expect(await withStore((store) => store.getSetting(ASKED_SETTING))).toBeDefined()
})
