import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GameStore } from '../store'
import { scandinavian, scholars } from './drillFixtures'
import { buildDrills } from './drills'
import { newCard, review } from './scheduler'
import {
  SESSION_GAME_LIMIT,
  SESSION_NEW_LIMIT,
  SESSION_SIZE,
  createDrillLoader,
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
    expect(ids(session)).toEqual(['find-better-move:a:20', 'find-better-move:a:24', 'safe-or-blunder:b:20'])
    // With room for more of one game, the same position is still used once.
    expect(ids(await planSession(cards, NOW, loaderWithout(), { gameLimit: 9 }))).toEqual([
      'find-better-move:a:20',
      'find-better-move:a:24',
      'safe-or-blunder:b:20',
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
    const read = vi.spyOn(store, 'getGame')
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
