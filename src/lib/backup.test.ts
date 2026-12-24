// @vitest-environment node
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { DETAILS_SETTING, DETAILS_VERSION, PROGRESS_SETTING } from './analysis/backfill'
import { ANALYSIS_RULES } from './analysis/rules'
import { BACKUP_VERSION, BackupError, backupFileName, buildBackup, parseBackup } from './backup'
import type { StoredGame } from './game'
import { BACKUP_SETTING, GameStore } from './store'
import { syncCards } from './training/cardSync'
import { scandinavian as makeScandinavian, scotch as makeScotch, type DrillFixture } from './training/drillFixtures'
import type { ReviewCard } from './training/types'

const NOW = Date.UTC(2026, 11, 24, 12)
/** A moment when Lichess existed, for tests about imported time. */
const T = 1_700_000_000_000
const CARD = 'find-better-move:scandi01:20'

// Made once, because working out the labels is slow.
const SCANDINAVIAN = makeScandinavian()
const SCOTCH = makeScotch()

function scandinavian(id = SCANDINAVIAN.game.id): DrillFixture {
  const { game, analysis, mistakes } = structuredClone(SCANDINAVIAN)
  return { game: { ...game, id }, analysis: { ...analysis, gameId: id }, mistakes }
}
const scotch = (): DrillFixture => structuredClone(SCOTCH)

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

/** Another browser with its own empty database. */
function otherDevice(): Promise<GameStore> {
  return GameStore.open(`device-${Math.random()}`)
}

/** Stores two analysed games with their drills. The given card was answered. */
async function fill(target: GameStore, answered: Partial<ReviewCard> = {}) {
  const fixtures = [scandinavian(), scotch()]
  await target.addGames(fixtures.map((fixture) => fixture.game))
  for (const { game, analysis, mistakes } of fixtures) await target.saveAnalysis(analysis, game.playedAt, mistakes)
  await target.setSetting(DETAILS_SETTING, DETAILS_VERSION)
  await syncCards(target, { now: () => 1000 })
  await answer(target, CARD, { reviews: 3, streak: 2, lapses: 1, intervalDays: 3, dueAt: NOW, lastReviewedAt: 5000, ...answered })
}

async function answer(target: GameStore, id: string, change: Partial<ReviewCard>) {
  const card = await target.getCard(id)
  if (!card) throw new Error(`No card ${id}`)
  await target.putCards([{ ...card, ...change }])
}

async function backupOf(target: GameStore): Promise<string> {
  return buildBackup(await target.readBackupRecords(), NOW).text
}

/** Everything in the database that a backup is about. */
async function contents(target: GameStore) {
  const { games, analyses, mistakes, cards, settings } = await target.readBackupRecords()
  return { games, analyses, mistakes, cards, settings }
}

/** The backup of two games as plain data, for tests that damage it. */
async function plain(): Promise<any> {
  if (!plainText) {
    await fill(store)
    plainText = await backupOf(store)
  }
  return JSON.parse(plainText)
}
let plainText = ''

function refusal(content: string): BackupError {
  try {
    parseBackup(content)
  } catch (error) {
    if (error instanceof BackupError) return error
    throw error
  }
  throw new Error('The file was accepted')
}

describe('a backup restored into an empty browser', () => {
  it('brings everything back exactly', async () => {
    await fill(store)
    await store.setSetting('username', 'TestUser')
    const before = await contents(store)
    expect(before.cards.length).toBeGreaterThan(3)

    const empty = await otherDevice()
    const result = await empty.restore(parseBackup(await backupOf(store)))

    expect(result).toEqual({ added: 2, existing: 0, different: 0, progress: 1 })
    expect(await contents(empty)).toEqual(before)
    expect(await empty.getCard(CARD)).toMatchObject({ reviews: 3, streak: 2, dueAt: NOW })
    expect(await empty.getSetting(BACKUP_SETTING)).toBe(String(NOW))

    // The card sync finds every drill in place and changes nothing.
    expect(await syncCards(empty)).toMatchObject({ completed: true, created: 0, deleted: 0 })
    expect((await contents(empty)).cards).toEqual(before.cards)
  })

  it('keeps every kind of optional field', async () => {
    const played: StoredGame = {
      id: 'pgn-0123456789abcdef',
      source: 'pgn',
      userColor: 'white',
      white: { name: '<img src=x onerror=alert(1)>', rating: 830 },
      black: { name: '__proto__' },
      result: '*',
      playedAt: Date.UTC(1851, 5, 21),
      speed: 'ultraBullet',
      rated: false,
      opening: 'Bird\u2019s Opening "x"',
      moves: 'e4 e5 -- O-O bxa8=Q+ N1xd2#',
      clocks: [100, 90.5],
      clock: { initial: 60, increment: 0 },
      evals: [{ cp: 1 }, { mate: -3, best: 'e7e8q' }, {}],
      division: { middle: 3 },
    }
    await store.addGames([played])
    await store.saveAnalysis({ gameId: played.id, source: 'engine', evals: [], analysedAt: 5, error: 'x' }, 0, [])
    await store.putCards([
      { ...(await cardLike(played.id)), playedAt: played.playedAt } as ReviewCard,
    ])
    const other = await otherDevice()
    await other.restore(parseBackup(await backupOf(store)))
    expect(await contents(other)).toEqual(await contents(store))
    expect((await other.listCards())[0]).toHaveProperty('playedAt', played.playedAt)
  })

  it('loads a file without the newer optional fields', async () => {
    const file = await plain()
    delete file.settings
    for (const entry of file.games) {
      delete entry.analysis.rules
      for (const mistake of entry.mistakes) {
        delete mistake.phase
        delete mistake.clockSeconds
      }
    }
    const other = await otherDevice()
    await other.setSetting(DETAILS_SETTING, DETAILS_VERSION)
    await other.setSetting(PROGRESS_SETTING, 'x')
    await other.restore(parseBackup(JSON.stringify(file)))

    expect(await other.countGames()).toBe(2)
    // Both games are due to be analysed again, and the labels to be worked out again.
    expect(await other.countOutdatedAnalyses()).toBe(2)
    expect(await other.getSetting(DETAILS_SETTING)).toBeUndefined()
    expect(await other.getSetting(PROGRESS_SETTING)).toBeUndefined()
  })
})

async function cardLike(gameId: string): Promise<ReviewCard> {
  return {
    id: `safe-or-blunder:${gameId}:2`,
    kind: 'safe-or-blunder',
    gameId,
    ply: 2,
    dueAt: 1,
    intervalDays: 0,
    ease: 2.5,
    streak: 0,
    lapses: 0,
    reviews: 0,
    createdAt: 1,
  }
}

describe('a backup merged into other data', () => {
  let other: GameStore
  beforeEach(async () => {
    other = await otherDevice()
  })
  const merge = async () => other.restore(parseBackup(await backupOf(store)))

  it('adds the games that are missing and keeps the others and the username', async () => {
    await fill(store)
    await store.setSetting('username', 'FromBackup')
    const mine = scandinavian('mygame01')
    await other.addGames([mine.game])
    await other.saveAnalysis(mine.analysis, 0, mine.mistakes)
    await other.setSetting('username', 'Mine')
    const before = await contents(other)

    expect(await merge()).toMatchObject({ added: 2, existing: 0 })
    const after = await contents(other)
    expect(after.games).toHaveLength(3)
    expect(after.games).toContainEqual(before.games[0])
    expect(after.analyses).toContainEqual(before.analyses[0])
    for (const mistake of before.mistakes) expect(after.mistakes).toContainEqual(mistake)
    expect(await other.getSetting('username')).toBe('Mine')
    // The backup does not hold what was here before, so it is not the last backup of this device.
    expect(await other.getSetting(BACKUP_SETTING)).toBeUndefined()
  })

  it.each<[string, Partial<ReviewCard>, Partial<ReviewCard>, 'mine' | 'theirs']>([
    ['more reviews in the backup', { reviews: 2, lastReviewedAt: 9000 }, { reviews: 3, lastReviewedAt: 5000 }, 'theirs'],
    ['more reviews here', { reviews: 4, lastReviewedAt: 1000 }, { reviews: 3, lastReviewedAt: 5000 }, 'mine'],
    ['a later review in the backup', { reviews: 3, lastReviewedAt: 4000 }, { reviews: 3, lastReviewedAt: 5000 }, 'theirs'],
    ['a later review here', { reviews: 3, lastReviewedAt: 6000 }, { reviews: 3, lastReviewedAt: 5000 }, 'mine'],
  ])('keeps the right card with %s', async (_what, mine, theirs, winner) => {
    await fill(store, theirs)
    await fill(other, mine)
    const expected = await (winner === 'mine' ? other : store).getCard(CARD)

    expect(await merge()).toEqual({ added: 0, existing: 2, different: 0, progress: winner === 'mine' ? 0 : 1 })
    expect(await other.getCard(CARD)).toEqual(expected)
  })

  it('changes nothing the second time', async () => {
    await fill(store)
    await merge()
    const once = await contents(other)
    expect(await merge()).toEqual({ added: 0, existing: 2, different: 0, progress: 0 })
    expect(await contents(other)).toEqual(once)
  })

  it('leaves a game alone that has other moves or the other side here', async () => {
    await fill(store)
    const { game } = scandinavian()
    await other.addGames([{ ...game, userColor: game.userColor === 'white' ? 'black' : 'white' }])
    await other.addGames([{ ...scotch().game, moves: 'e4 e5' }])
    const before = await contents(other)
    expect(await merge()).toEqual({ added: 0, existing: 2, different: 2, progress: 0 })
    expect({ ...(await contents(other)), settings: null }).toEqual({ ...before, settings: null })
  })

  it('takes the side and the progress for an upload whose side is unknown here', async () => {
    await fill(store)
    const { game, analysis, mistakes } = scandinavian()
    const { userColor: _side, ...unknown } = game
    await other.addGames([unknown])
    await other.saveAnalysis({ ...analysis, analysedAt: 1 }, 0, mistakes.slice(1))

    await merge()
    expect(await other.getGame(game.id)).toEqual(game)
    expect(await other.getAnalysis(game.id)).toEqual(await store.getAnalysis(game.id))
    expect(await other.listGameMistakes(game.id)).toEqual(await store.listGameMistakes(game.id))
    expect(await other.getCard(CARD)).toMatchObject({ reviews: 3 })
  })

  it('takes the Lichess copy of a game uploaded here, keeps the drills and has it analysed again', async () => {
    await fill(store)
    const { game, analysis, mistakes } = scandinavian()
    const { importedFor: _user, ...rest } = game
    await other.addGames([{ ...rest, source: 'pgn' }])
    await other.saveAnalysis(analysis, game.playedAt, mistakes)
    await syncCards(other)
    await answer(other, CARD, { reviews: 9, streak: 9 })

    await merge()
    expect(await other.getGame(game.id)).toEqual(game)
    expect(await other.getCard(CARD)).toMatchObject({ reviews: 9 })
    expect((await other.getAnalysis(game.id))?.rules).toBeUndefined()
  })

  it('takes an up to date analysis for one that is due, but never at the cost of an answered drill', async () => {
    await fill(store)
    const { game, analysis, mistakes } = scandinavian()
    const outdated = async (keepAnswered: boolean) => {
      other = await otherDevice()
      const data = parseBackup(await backupOf(store))
      const entry = data.games.find((candidate) => candidate.game.id === game.id)!
      delete entry.analysis!.rules
      entry.analysis!.analysedAt = 77
      // Here a move is flagged that the newer analysis no longer flags.
      const ply = Math.max(...mistakes.map((mistake) => mistake.ply)) + 2
      const extra = { ...entry.mistakes[0], ply, id: `${game.id}:${ply}` }
      entry.mistakes = [...entry.mistakes, extra]
      const card = { ...(await store.getCard(CARD))!, ply, id: `find-better-move:${game.id}:${ply}` }
      entry.cards = [{ ...card, reviews: keepAnswered ? 1 : 0 }]
      await other.restore(data)
      expect((await other.getAnalysis(game.id))?.analysedAt).toBe(77)
      await merge()
      return { card: await other.getCard(card.id), analysis: await other.getAnalysis(game.id) }
    }

    expect((await outdated(false)).analysis).toEqual({ ...analysis, rules: ANALYSIS_RULES })
    const kept = await outdated(true)
    expect(kept.analysis?.analysedAt).toBe(77)
    expect(kept.card).toMatchObject({ reviews: 1 })
  })

  it('writes nothing when it fails half way', async () => {
    await fill(store)
    const mine = scandinavian('mygame01')
    await other.addGames([mine.game])
    const before = await contents(other)
    const data = parseBackup(await backupOf(store))
    const put = IDBObjectStore.prototype.put
    let calls = 0
    IDBObjectStore.prototype.put = function (...args) {
      if (++calls === 12) throw new DOMException('Full', 'QuotaExceededError')
      return put.apply(this, args)
    }
    try {
      await expect(other.restore(data)).rejects.toMatchObject({ name: 'QuotaExceededError' })
    } finally {
      IDBObjectStore.prototype.put = put
    }
    expect(calls).toBe(12)
    expect(await contents(other)).toEqual(before)
    // The same file goes through afterwards.
    expect(await other.restore(data)).toMatchObject({ added: 2 })
  })

  it('notes the time between the Lichess games of the two sides, also from the backup', async () => {
    const at = (id: string, playedAt: number): StoredGame => ({ ...scandinavian(id).game, playedAt, importedFor: 'testuser' })
    await store.addGames([at('newgame1', T + 5000), at('newgame2', T + 6000)])
    await other.addGames([at('oldgame1', T + 1000), at('oldgame2', T + 2000)])
    await merge()
    const gap = { user: 'testuser', since: T + 2001, until: T + 4999 }
    expect(await other.listImportGaps('TestUser')).toEqual([gap])
    await merge()
    expect(await other.listImportGaps('TestUser')).toEqual([gap])

    const third = await otherDevice()
    await third.restore(parseBackup(await backupOf(other)))
    expect(await third.listImportGaps('testuser')).toEqual([gap])
    await third.removeOwner('testuser')
    expect(await third.listImportGaps('testuser')).toEqual([])
  })

  describe('and what the imports have covered', () => {
    const state = (from: number, to: number, ...ids: string[]) => ({
      user: 'testuser',
      from,
      to,
      ongoing: ids.map((id, i) => ({ id, createdAt: to - i })),
    })
    const at = (id: string, playedAt: number): StoredGame => ({ ...scandinavian(id).game, playedAt, importedFor: 'testuser' })

    it('comes along into an empty browser', async () => {
      await store.saveImportState(state(T + 1000, T + 2000, 'slowgame'))
      await merge()
      expect(await other.importState('testuser')).toEqual(state(T + 1000, T + 2000, 'slowgame'))
    })

    it('is joined, with the unfinished games of both sides and the time in between as a gap', async () => {
      await store.saveImportState(state(T + 5000, T + 6000, 'slowgame', 'bothgame'))
      await other.saveImportState(state(T + 1000, T + 2000, 'minegame'))
      await merge()
      await merge()
      const joined = await other.importState('testuser')
      expect(joined).toMatchObject({ from: T + 1000, to: T + 6000 })
      expect(joined?.ongoing.map((game) => game.id)).toEqual(['slowgame', 'bothgame', 'minegame'])
      expect(await other.listImportGaps('testuser')).toEqual([{ user: 'testuser', since: T + 2001, until: T + 4999 }])
    })

    it('counts for the gap, not the games: variants seen on either side are no gap', async () => {
      await store.addGames([at('newgame1', T + 5000)])
      await store.saveImportState(state(T + 1500, T + 5000))
      await other.addGames([at('oldgame1', T + 1000)])
      await other.saveImportState(state(T + 1000, T + 2000))
      await merge()
      expect(await other.listImportGaps('testuser')).toEqual([])
    })

    it('has the time of a backup from an earlier version looked through again', async () => {
      await store.addGames([at('newgame1', T + 5000), at('newgame2', T + 6000)])
      await other.saveImportState(state(T + 1000, T + 7000))
      const file = JSON.parse(await backupOf(store))
      delete file.settings.importStates
      await other.restore(parseBackup(JSON.stringify(file)))
      expect(await other.importState('testuser')).toEqual({ ...state(T + 1000, T + 7000), recheckFrom: T + 5000 })
    })

    it.each<[string, (file: any) => void]>([
      ['ends in the future', (file) => (file.settings.importStates[0].to = Date.now() + 100_000_000)],
      ['begins before Lichess', (file) => (file.settings.importStates[0].from = 0)],
    ])('is taken from the games when it %s', async (_what, change) => {
      await store.addGames([at('newgame1', T + 5000), at('newgame2', T + 6000)])
      await store.saveImportState(state(T + 5000, T + 6000))
      const file = JSON.parse(await backupOf(store))
      change(file)
      await other.restore(parseBackup(JSON.stringify(file)))
      expect(await other.getSetting('importStates')).toBe(JSON.stringify([state(T + 5000, T + 6000)]))
    })

    it('does not begin at a correspondence game in a backup from an earlier version', async () => {
      await store.addGames([{ ...at('slowgame', T), speed: 'correspondence' }, at('newgame1', T + 5000), at('newgame2', T + 6000)])
      const file = JSON.parse(await backupOf(store))
      delete file.settings.importStates
      await other.restore(parseBackup(JSON.stringify(file)))
      expect(await other.importState('testuser')).toMatchObject({ from: T + 5000, to: T + 6000 })
    })

    it('keeps which unfinished games were missing in an answer, unless the other side saw them since', async () => {
      const missed = (...ids: string[]) => ({
        ...state(T + 1000, T + 2000),
        ongoing: ['slowgame', 'bothgame'].map((id, i) => ({ id, createdAt: T - i, ...(ids.includes(id) ? { missed: true } : {}) })),
      })
      await store.saveImportState(missed('slowgame', 'bothgame'))
      await other.saveImportState(missed('bothgame'))
      await merge()
      expect(await other.importState('testuser')).toEqual(missed('bothgame'))
    })
  })

  it('takes a Lichess analysis that only the backup has, and keeps the cards', async () => {
    await fill(store)
    await fill(other)
    const copy = { ...scandinavian().game, evals: SCANDINAVIAN.analysis.evals.slice(1).map(({ cp }) => ({ cp })) }
    await store.addGames([copy])
    const before = await other.listCards()
    await merge()
    expect(await other.getGame(copy.id)).toEqual(copy)
    expect(await other.countOutdatedAnalyses()).toBe(1)
    expect(await other.listCards()).toEqual(before)

    // The other way round nothing is taken away.
    await store.restore(parseBackup(await backupOf(await otherWithout(copy))))
    expect(await store.getGame(copy.id)).toEqual(copy)
  })

  /** A device with an analysed copy of a game that has no Lichess analysis. */
  async function otherWithout(copy: StoredGame): Promise<GameStore> {
    const device = await otherDevice()
    const { evals: _evals, ...game } = copy
    await device.addGames([game])
    await device.saveAnalysis(scandinavian().analysis, game.playedAt, scandinavian().mistakes)
    return device
  }

  it('has a game analysed again when the analysis in the backup is from a copy without the Lichess one', async () => {
    const copy = { ...scandinavian().game, evals: SCANDINAVIAN.analysis.evals.slice(1).map(({ cp }) => ({ cp })) }
    await other.addGames([copy])
    await other.restore(parseBackup(await backupOf(await otherWithout(copy))))
    expect(await other.getGame(copy.id)).toEqual(copy)
    expect(await other.countOutdatedAnalyses()).toBe(1)
  })
})

describe('parseBackup on files that are not right', () => {
  it.each(['', 'not json', '[]', 'null', '42', '{}', '{"format":"other","version":1}', '[Event "a PGN file"]\n\n1. e4 *'])(
    'refuses %j as not a backup',
    (content) => expect(refusal(content).kind).toBe('not-a-backup'),
  )

  it('refuses a file that was cut off', async () => {
    const content = JSON.stringify(await plain())
    expect(refusal(content.slice(0, -20)).kind).toBe('not-a-backup')
  })

  it('refuses a newer format politely and does not look at the rest', async () => {
    const error = refusal(JSON.stringify({ format: 'chess-trainer-backup', version: BACKUP_VERSION + 1, games: 'changed' }))
    expect(error.kind).toBe('newer')
    expect(error.message).toContain('newer version of the app')
  })

  const damage: [string, (file: any) => void][] = [
    ['a version that is no number', (file) => (file.version = '1')],
    ['version 0', (file) => (file.version = 0)],
    ['games that are no list', (file) => (file.games = { length: 1 })],
    ['a game that is null', (file) => (file.games[0] = null)],
    ['a game twice', (file) => file.games.push(file.games[0])],
    ['no date', (file) => delete file.exportedAt],
    ['an id that is a number', (file) => (file.games[0].game.id = 12345678)],
    ['an id with script text', (file) => (file.games[0].game.id = '<script>')],
    ['an id that is __proto__', (file) => (file.games[0].game.id = '__proto__')],
    ['a name that is an object', (file) => (file.games[0].game.white.name = { toString: 'x' })],
    ['an unknown source', (file) => (file.games[0].game.source = 'elsewhere')],
    ['an unknown side', (file) => (file.games[0].game.userColor = 'red')],
    ['a date that is text', (file) => (file.games[0].game.playedAt = '2024')],
    ['a huge date', (file) => (file.games[0].game.playedAt = 1e300)],
    ['moves that are no moves', (file) => (file.games[0].game.moves = 'e4 <b>e5</b>')],
    ['no moves', (file) => (file.games[0].game.moves = '')],
    ['a clock that is null', (file) => (file.games[0].game.clocks = [null])],
    ['too few evaluations', (file) => file.games[0].analysis.evals.pop()],
    ['a huge evaluation', (file) => (file.games[0].analysis.evals[0].cp = 1e99)],
    ['an analysis of another game', (file) => (file.games[0].analysis.gameId = file.games[1].game.id)],
    ['a mistake of another game', (file) => (file.games[0].mistakes[0].id = 'scotch01:1')],
    ['a mistake twice', (file) => file.games[0].mistakes.push(file.games[0].mistakes[0])],
    ['a position with a line break', (file) => (file.games[0].mistakes[0].fenBefore += '\nquit')],
    ['a flag that is text', (file) => (file.games[0].mistakes[0].missedMate = 'false')],
    ['mistakes without an analysis', (file) => delete file.games[0].analysis],
    ['a card twice', (file) => file.games[0].cards.push(file.games[0].cards[0])],
    ['a card of another game', (file) => (file.games[0].cards[0].gameId = file.games[1].game.id)],
    ['a card with a huge due time', (file) => (file.games[0].cards[0].dueAt = 1e15)],
    ['a card with a due time that is null', (file) => (file.games[0].cards[0].dueAt = null)],
    ['a card with a huge number of reviews', (file) => (file.games[0].cards[0].reviews = 1e12)],
    ['a card with half a review', (file) => (file.games[0].cards[0].reviews = 0.5)],
    ['a card with more right answers than answers', (file) => (file.games[0].cards[0].streak = 99)],
    ['a card of an unknown kind', (file) => (file.games[0].cards[0].kind = 'constructor')],
    ['a setting that is an object', (file) => (file.settings.username = {})],
    ['a gap that is no span', (file) => (file.settings.importGaps = [{ user: 'a' }])],
    ['a gap before 1970', (file) => (file.settings.importGaps = [{ user: 'me', since: -1, until: 5 }])],
    ['a gap that ends first', (file) => (file.settings.importGaps = [{ user: 'me', since: 6, until: 5 }])],
    ['a gap in the far future', (file) => (file.settings.importGaps = [{ user: 'me', since: 6, until: 2e14 }])],
    ['an import state that ends first', (file) => (file.settings.importStates = [{ user: 'me', from: 6, to: 5, ongoing: [] }])],
    ['an import state without a list', (file) => (file.settings.importStates = [{ user: 'me', from: 5, to: 6 }])],
    [
      'an unfinished game with a strange id',
      (file) => (file.settings.importStates = [{ user: 'me', from: 5, to: 6, ongoing: [{ id: 'a,b/../c', createdAt: 5 }] }]),
    ],
    ['too many gaps', (file) => (file.settings.importGaps = Array(101).fill({ user: 'me', since: 5, until: 5 }))],
  ]
  it.each(damage)('refuses %s', async (_what, change) => {
    const file = await plain()
    parseBackup(JSON.stringify(file))
    change(file)
    const error = refusal(JSON.stringify(file))
    expect(error.kind).toBe('damaged')
    expect(error.message).toBe('This backup is damaged, so it cannot be restored. Nothing was changed.')
  })

  it('refuses numbers too large for JavaScript', async () => {
    const content = JSON.stringify(await plain()).replace(/"dueAt":\d+/, '"dueAt":1e999')
    expect(refusal(content).kind).toBe('damaged')
  })

  it('drops unknown fields and labels, and is not fooled by __proto__', async () => {
    const file = await plain()
    file.games[0].cards[0].extra = { a: 1 }
    file.games[0].mistakes[0].labels = ['hung-piece', 'constructor', 'made-by-a-newer-version']
    const content = JSON.stringify(file)
      .replace('"cards":[{', '"cards":[{"__proto__":{"reviews":7},')
      .replace('{"format"', '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"format"')
    const backup = parseBackup(content)

    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    const { extra: _extra, ...clean } = file.games[0].cards[0]
    expect(backup.games[0].cards[0]).toEqual(clean)
    expect(Object.getPrototypeOf(backup.games[0].cards[0])).toBe(Object.prototype)
    expect(backup.games[0].mistakes[0].labels).toEqual(['hung-piece'])

    // A field that is only on the prototype does not count as given.
    delete file.games[0].cards[0].reviews
    const inherited = JSON.stringify(file).replace('"cards":[{', '"cards":[{"__proto__":{"reviews":7},')
    expect(refusal(inherited).kind).toBe('damaged')
  })
})

describe('buildBackup', () => {
  it('leaves out and counts damaged records, so that the file can always be restored', async () => {
    await fill(store)
    const records = await store.readBackupRecords()
    records.games.push({ ...records.games[0], id: 'too long an id' })
    records.analyses.find((analysis) => analysis.gameId === 'scandi01')!.evals.pop()
    records.cards.find((card) => card.gameId !== 'scandi01')!.dueAt = Number.NaN
    // Left behind by a game that is gone: not worth a word.
    records.cards.push({ ...records.cards[0], gameId: 'gonegone', id: 'spot-threat:gonegone:1' })

    const built = buildBackup(records, NOW)
    expect(built).toMatchObject({ games: 2, leftOut: 3 })
    const backup = parseBackup(built.text)
    expect(backup.games.map((entry) => entry.analysis !== undefined).sort()).toEqual([false, true])
  })

  it('names the file by the local date', () => {
    expect(backupFileName(new Date(2026, 0, 5, 23, 59).getTime())).toBe('chess-trainer-backup-2026-01-05.json')
  })
})
