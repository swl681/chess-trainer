import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MistakeLabel } from '../analysis/types'
import { GameStore } from '../store'
import { scandinavian, scholars } from './drillFixtures'
import { buildDrills } from './drills'
import { newCard, review } from './scheduler'
import {
  SESSION_GAME_LIMIT,
  SESSION_NEW_LIMIT,
  SESSION_NEW_RESERVE,
  SESSION_SIZE,
  createDrillLoader,
  loadDueCards,
  newPlaces,
  planSession,
  tallySession,
  untilText,
  type DrillLoader,
} from './session'
import type { DrillKind, ReviewCard } from './types'

const NOW = 1_000_000_000

function fresh(kind: DrillKind, gameId: string, ply: number): ReviewCard {
  return newCard({ id: `${kind}:${gameId}:${ply}`, kind, gameId, ply }, 500)
}

/** A card answered before and due `minutesAgo` minutes ago. */
function overdue(kind: DrillKind, gameId: string, ply: number, minutesAgo: number): ReviewCard {
  return { ...review(fresh(kind, gameId, ply), true, 600), dueAt: NOW - minutesAgo * 60_000 }
}

/** A loader that finds a drill for every card except the listed ids. */
function loaderWithout(...missing: string[]): DrillLoader {
  const fixture = scandinavian()
  const [drill] = buildDrills(fixture.game, fixture.analysis, fixture.mistakes)
  return async (card) => (missing.includes(card.id) ? undefined : { drill: { ...drill, id: card.id }, game: fixture.game })
}

const ids = (items: { card: ReviewCard }[]) => items.map((item) => item.card.id)

describe('planSession', () => {
  it('has the default size and limit of new cards', () => {
    expect(SESSION_SIZE).toBe(10)
    expect(SESSION_NEW_LIMIT).toBe(5)
    expect(SESSION_NEW_RESERVE).toBe(3)
  })

  it('keeps three places for new cards when more reviews are due than fit', async () => {
    const reviews = Array.from({ length: 12 }, (_, n) => overdue('spot-threat', `old${n}`, 4, 20 - n))
    const cards = [...reviews, ...Array.from({ length: 8 }, (_, n) => fresh('find-better-move', `new${n}`, 2))]

    expect(ids(await planSession(cards, NOW, loaderWithout()))).toEqual([
      ...reviews.slice(0, 7).map((card) => card.id),
      ...[0, 1, 2].map((n) => `find-better-move:new${n}:2`),
    ])
  })

  it('gives the places that new cards leave empty back to the reviews', async () => {
    const reviews = Array.from({ length: 12 }, (_, n) => overdue('spot-threat', `old${n}`, 4, 20 - n))
    const cards = [...reviews, fresh('find-better-move', 'new0', 2), fresh('find-better-move', 'new1', 2)]

    // One of the two new cards has no drill, so nine places are left.
    expect(ids(await planSession(cards, NOW, loaderWithout('find-better-move:new0:2')))).toEqual([
      ...reviews.slice(0, 9).map((card) => card.id),
      'find-better-move:new1:2',
    ])
  })

  it('keeps fewer places for new cards while many reviews are due, but always one', async () => {
    expect([0, 29, 30, 59, 60, 5000].map((due) => newPlaces(due))).toEqual([3, 3, 2, 2, 1, 1])
    expect(newPlaces(5000, 0)).toBe(0)
    const newCards = Array.from({ length: 8 }, (_, n) => fresh('find-better-move', `new${n}`, 2))
    const newIn = async (reviews: number) => {
      const due = Array.from({ length: reviews }, (_, n) => overdue('spot-threat', `old${n}`, 4, n))
      const session = await planSession([...due, ...newCards], NOW, loaderWithout())
      expect(session).toHaveLength(10)
      return session.filter((item) => item.card.reviews === 0).length
    }
    expect(await newIn(29)).toBe(3)
    expect(await newIn(30)).toBe(2)
    expect(await newIn(400)).toBe(1)
  })

  it('takes missed mates, then missed captures first among the cards of one kind from one game', async () => {
    const labels: Record<number, MistakeLabel[]> = {
      10: [],
      12: ['hung-piece'],
      14: ['hung-piece', 'missed-capture'],
      16: ['missed-mate'],
    }
    const plain = loaderWithout()
    const load: DrillLoader = async (card) => {
      const loaded = await plain(card)
      return loaded && { ...loaded, drill: { ...loaded.drill, labels: labels[card.ply] } }
    }
    const cards = [10, 12, 14, 16].map((ply) => fresh('find-better-move', 'a', ply))

    const session = await planSession(cards, NOW, load, { gameLimit: 4 })

    expect(session.map((item) => item.card.ply)).toEqual([16, 14, 12, 10])
    expect(session.map((item) => item.drill.id)).toEqual(ids(session))
  })

  it('takes at most ten cards, the most overdue first', async () => {
    const cards = Array.from({ length: 14 }, (_, n) => overdue('find-better-move', `g${n}`, 2, n))

    const session = await planSession(cards, NOW, loaderWithout())

    expect(session).toHaveLength(10)
    expect(ids(session)[0]).toBe('find-better-move:g13:2')
    expect(ids(session)[9]).toBe('find-better-move:g4:2')
    expect(session[0].drill.id).toBe('find-better-move:g13:2')
  })

  it('takes at most five new cards, after the overdue ones', async () => {
    const cards = [
      ...Array.from({ length: 8 }, (_, n) => fresh('find-better-move', `new${n}`, 2)),
      overdue('spot-threat', 'old1', 4, 5),
      overdue('spot-threat', 'old2', 4, 9),
    ]

    const session = await planSession(cards, NOW, loaderWithout())

    expect(ids(session)).toEqual([
      'spot-threat:old2:4',
      'spot-threat:old1:4',
      'find-better-move:new0:2',
      'find-better-move:new1:2',
      'find-better-move:new2:2',
      'find-better-move:new3:2',
      'find-better-move:new4:2',
    ])
  })

  it('leaves out cards that are not due', async () => {
    const later = { ...overdue('find-better-move', 'g1', 2, 0), dueAt: NOW + 1 }

    expect(await planSession([later], NOW, loaderWithout())).toEqual([])
  })

  it('never puts two drills of the same game and ply in one session', async () => {
    const cards = [
      fresh('find-better-move', 'a', 20),
      fresh('spot-threat', 'a', 20),
      fresh('safe-or-blunder', 'a', 20),
      fresh('find-better-move', 'a', 24),
      fresh('safe-or-blunder', 'b', 20),
    ]

    const session = await planSession(cards, NOW, loaderWithout())

    // The first card of a position stays, the others wait for a later session.
    expect(ids(session)).toEqual(['find-better-move:a:20', 'safe-or-blunder:b:20', 'find-better-move:a:24'])
    // With room for more of one game, the same position is still used once.
    expect(ids(await planSession(cards, NOW, loaderWithout(), { gameLimit: 9 }))).toEqual([
      'find-better-move:a:20',
      'safe-or-blunder:b:20',
      'find-better-move:a:24',
    ])
  })

  it('keeps the overdue card when a new card shares its position', async () => {
    const cards = [fresh('find-better-move', 'a', 20), overdue('safe-or-blunder', 'a', 20, 1)]

    expect(ids(await planSession(cards, NOW, loaderWithout()))).toEqual(['safe-or-blunder:a:20'])
  })

  it('takes at most two drills of one game and fills the places from other games', async () => {
    const cards = [
      ...[2, 4, 6, 8].map((ply, n) => overdue('find-better-move', 'a', ply, 40 - n)),
      overdue('find-better-move', 'b', 2, 10),
      overdue('spot-threat', 'b', 4, 9),
      overdue('safe-or-blunder', 'b', 6, 8),
      overdue('find-better-move', 'c', 2, 1),
    ]

    const session = await planSession(cards, NOW, loaderWithout())

    expect(ids(session)).toEqual([
      'find-better-move:a:2',
      'find-better-move:a:4',
      'find-better-move:b:2',
      'spot-threat:b:4',
      'find-better-move:c:2',
    ])
    expect(SESSION_GAME_LIMIT).toBe(2)
    expect(ids(await planSession(cards, NOW, loaderWithout(), { gameLimit: 1 }))).toEqual([
      'find-better-move:a:2',
      'find-better-move:b:2',
      'find-better-move:c:2',
    ])
  })

  it('does not count a card without a drill against the limit of its game', async () => {
    const cards = [2, 4, 6].map((ply, n) => overdue('find-better-move', 'a', ply, 40 - n))

    const session = await planSession(cards, NOW, loaderWithout('find-better-move:a:2'))

    expect(ids(session)).toEqual(['find-better-move:a:4', 'find-better-move:a:6'])
  })

  it('drops cards without a drill and fills their places', async () => {
    const cards = Array.from({ length: 12 }, (_, n) => overdue('find-better-move', `g${n}`, 2, 20 - n))

    const session = await planSession(cards, NOW, loaderWithout('find-better-move:g0:2', 'find-better-move:g5:2'))

    expect(ids(session)).toEqual([1, 2, 3, 4, 6, 7, 8, 9, 10, 11].map((n) => `find-better-move:g${n}:2`))
  })

  it('does not count a dropped new card against the limit of new cards', async () => {
    const cards = Array.from({ length: 7 }, (_, n) => fresh('find-better-move', `g${n}`, 2))

    const session = await planSession(cards, NOW, loaderWithout('find-better-move:g1:2'))

    expect(ids(session)).toEqual([0, 2, 3, 4, 5].map((n) => `find-better-move:g${n}:2`))
  })

  it('does not free a position that only a card without a drill asked for', async () => {
    const cards = [fresh('find-better-move', 'a', 20), fresh('safe-or-blunder', 'a', 20)]

    const session = await planSession(cards, NOW, loaderWithout('find-better-move:a:20'))

    expect(ids(session)).toEqual(['safe-or-blunder:a:20'])
  })

  it('takes other limits', async () => {
    const cards = Array.from({ length: 6 }, (_, n) => fresh('find-better-move', `g${n}`, 2))

    expect(await planSession(cards, NOW, loaderWithout(), { size: 3, newLimit: 2 })).toHaveLength(2)
    expect(await planSession(cards, NOW, loaderWithout(), { size: 3, newLimit: 9 })).toHaveLength(3)
    expect(await planSession(cards, NOW, loaderWithout(), { size: 0 })).toEqual([])
  })

  it('gives an empty session when nothing is due', async () => {
    expect(await planSession([], NOW, loaderWithout())).toEqual([])
  })
})

/** Pseudo-random numbers from 0 to 1, the same ones every time. */
function randomNumbers(seed: number): () => number {
  let state = seed
  return () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647
}

/**
 * One session a day for `days` days, 80 percent of the answers right. There
 * are `start` cards of older games at first, and every seventh day brings
 * `weekly` cards of six games played in the week before.
 */
async function practise({ start, weekly, days }: { start: number; weekly: number; days: number }) {
  const DAY = 86_400_000
  const KINDS: DrillKind[] = ['find-better-move', 'safe-or-blunder', 'spot-threat', 'find-better-move', 'safe-or-blunder']
  const random = randomNumbers(7)
  const load = loaderWithout()
  const cards = new Map<string, ReviewCard>()
  const add = (count: number, games: number, name: string, now: number, span: number) => {
    for (let n = 0; n < count; n++) {
      const gameId = `${name}-${n % games}`
      const kind = KINDS[n % KINDS.length]
      const ply = 10 + 2 * Math.floor(n / games)
      const id = `${kind}:${gameId}:${ply}`
      cards.set(id, newCard({ id, kind, gameId, ply }, now, now - (((n % games) + 0.5) / games) * span))
    }
  }
  const begin = 1000 * DAY
  add(start, Math.ceil(start / 4), 'old', begin, 300 * DAY)
  const imported = new Map<string, number>()
  const wait: number[] = []
  let mostDue = 0
  for (let day = 0; day < days; day++) {
    const now = begin + day * DAY
    if (day > 0 && day % 7 === 0) {
      add(weekly, 6, `week${day}`, now, 7 * DAY)
      for (const card of cards.values()) if (card.createdAt === now) imported.set(card.id, day)
    }
    const due = [...cards.values()].filter((card) => card.dueAt <= now)
    mostDue = Math.max(mostDue, due.filter((card) => card.reviews > 0).length)
    for (const { card } of await planSession(due, now, load)) {
      if (card.reviews === 0 && imported.has(card.id)) wait.push(day - imported.get(card.id)!)
      cards.set(card.id, review(card, random() < 0.8, now))
    }
  }
  // Only imports that had a full week to come up are counted.
  const counted = [...imported.values()].filter((day) => day + 7 <= days).length
  return { shownInAWeek: wait.filter((each) => each < 7).length / counted, mostDue }
}

describe('three months of daily sessions', () => {
  it.each([60, 400])('shows the mistakes of new games within a week, with %i older cards waiting', async (start) => {
    const { shownInAWeek, mostDue } = await practise({ start, weekly: 10, days: 90 })
    expect(shownInAWeek).toBeGreaterThan(0.75)
    expect(mostDue).toBeLessThan(100)
  })

  it('shows half of them, and keeps the reviews in bounds, when more come in than fit', async () => {
    const { shownInAWeek, mostDue } = await practise({ start: 400, weekly: 20, days: 90 })
    expect(shownInAWeek).toBeGreaterThan(0.45)
    expect(mostDue).toBeLessThan(100)
  })
})

describe('loadDueCards', () => {
  let store: GameStore

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory()
    store = await GameStore.open()
  })

  afterEach(() => {
    store.close()
    vi.restoreAllMocks()
  })

  it('looks up the date of the game for new cards that lack it, and writes nothing', async () => {
    const { game } = scandinavian()
    await store.addGames([game, { ...game, id: 'undated', playedAt: 0 }])
    const cards = [
      fresh('find-better-move', 'gone', 2),
      fresh('find-better-move', 'scandi01', 2),
      fresh('find-better-move', 'undated', 2),
      { ...fresh('spot-threat', 'scandi01', 2), playedAt: 77 },
      overdue('safe-or-blunder', 'scandi01', 2, 1),
    ]
    await store.putCards(cards)

    const due = await loadDueCards(store, NOW)

    const dates = Object.fromEntries(due.map((card) => [card.id, card.playedAt]))
    expect(dates).toEqual({
      'find-better-move:gone:2': 0,
      'find-better-move:scandi01:2': game.playedAt,
      'find-better-move:undated:2': 0,
      'spot-threat:scandi01:2': 77,
      'safe-or-blunder:scandi01:2': undefined,
    })
    expect(await store.listCards()).toEqual([...cards].sort((a, b) => (a.id < b.id ? -1 : 1)))
  })

  it('looks up the date of a game that had none when its card was made', async () => {
    const { game } = scandinavian()
    await store.addGames([game])
    await store.putCards([{ ...fresh('spot-threat', 'scandi01', 2), playedAt: 0 }])
    expect(await loadDueCards(store, NOW)).toMatchObject([{ playedAt: game.playedAt }])
  })

  it('does not look when every new card has a date', async () => {
    await store.putCards([{ ...fresh('spot-threat', 'a', 2), playedAt: 5 }, overdue('spot-threat', 'b', 2, 1)])
    const dates = vi.spyOn(store, 'listGameDates')

    expect(await loadDueCards(store, NOW)).toHaveLength(2)
    expect(dates).not.toHaveBeenCalled()
  })
})

describe('createDrillLoader', () => {
  let store: GameStore

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory()
    store = await GameStore.open()
  })

  afterEach(() => {
    store.close()
    vi.restoreAllMocks()
  })

  it('finds the drill and the game of a card, and builds the drills of a game once', async () => {
    const { game, analysis, mistakes } = scandinavian()
    await store.addGames([game])
    await store.saveAnalysis(analysis, game.playedAt, mistakes)
    const read = vi.spyOn(store, 'readGameRecords')
    const load = createDrillLoader(store)
    const drills = buildDrills(game, analysis, mistakes)

    const loaded = await Promise.all(drills.map((drill) => load(newCard(drill, 0))))

    expect(loaded.map((entry) => entry?.drill)).toEqual(drills)
    expect(loaded[0]?.game).toEqual(game)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('finds nothing for a card whose drill cannot be built', async () => {
    const { game, analysis, mistakes } = scandinavian()
    const failed = scholars()
    await store.addGames([game, failed.game])
    await store.saveAnalysis(analysis, game.playedAt, mistakes)
    await store.saveAnalysis({ ...failed.analysis, evals: [], error: 'broken' }, 0, [])
    const load = createDrillLoader(store)

    expect(await load(fresh('find-better-move', 'scandi01', 3))).toBeUndefined()
    expect(await load(fresh('find-better-move', 'scholar1', 5))).toBeUndefined()
    expect(await load(fresh('find-better-move', 'nowhere', 5))).toBeUndefined()
  })
})

describe('tallySession', () => {
  it('counts the right answers and the missed kinds', () => {
    const tally = tallySession([
      { kind: 'safe-or-blunder', correct: false },
      { kind: 'find-better-move', correct: true },
      { kind: 'find-better-move', correct: false },
      { kind: 'safe-or-blunder', correct: false },
      { kind: 'spot-threat', correct: true },
    ])

    expect(tally).toEqual({
      total: 5,
      correct: 2,
      missed: [
        { kind: 'find-better-move', count: 1 },
        { kind: 'safe-or-blunder', count: 2 },
      ],
      again: 3,
    })
  })

  it('counts nothing for no answers', () => {
    expect(tallySession([])).toEqual({ total: 0, correct: 0, missed: [], again: 0 })
  })
})

describe('untilText', () => {
  it('words a wait in minutes, hours or days', () => {
    expect(untilText(0)).toBe('in 1 minute')
    expect(untilText(60_001)).toBe('in 2 minutes')
    expect(untilText(59 * 60_000)).toBe('in 59 minutes')
    expect(untilText(60 * 60_000)).toBe('in 1 hour')
    expect(untilText(23 * 3_600_000)).toBe('in 23 hours')
    expect(untilText(24 * 3_600_000)).toBe('in 1 day')
    expect(untilText(3 * 86_400_000)).toBe('in 3 days')
  })
})
