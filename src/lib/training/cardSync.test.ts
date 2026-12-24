import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ageAnalyses, fakeEngine, scholarsMateScript, storedGame } from '../__fixtures__/engine'
import { runAnalysisQueue } from '../analysis/analysisQueue'
import { DETAILS_SETTING } from '../analysis/backfill'
import { classifyMistake } from '../classify'
import { GameStore } from '../store'
import { SYNC_SETTING, SYNC_VERSION, syncCards } from './cardSync'
import { type DrillFixture, legals, scandinavian, scholars, scotch } from './drillFixtures'
import { buildDrills } from './drills'
import { newCard, review } from './scheduler'
import { createDrillLoader } from './session'
import type { ReviewCard } from './types'

let store: GameStore

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await GameStore.open()
})

afterEach(() => {
  store.close()
  vi.restoreAllMocks()
})

async function seed(...fixtures: DrillFixture[]) {
  await store.addGames(fixtures.map((fixture) => fixture.game))
  for (const { game, analysis, mistakes } of fixtures) await store.saveAnalysis(analysis, game.playedAt, mistakes)
}

function drillIds(...fixtures: DrillFixture[]): string[] {
  return fixtures
    .flatMap(({ game, analysis, mistakes }) => buildDrills(game, analysis, mistakes).map((drill) => drill.id))
    .sort()
}

async function cardIds(): Promise<string[]> {
  return (await store.listCards()).map((card) => card.id)
}

/** A card that fits no drill of the given game. */
function strayCard(gameId: string, ply = 1): ReviewCard {
  return newCard({ id: `find-better-move:${gameId}:${ply}`, kind: 'find-better-move', gameId, ply }, 5)
}

describe('syncCards', () => {
  it('creates a new card for every drill of the analysed games', async () => {
    await seed(scandinavian(), scotch())

    const result = await syncCards(store, { now: () => 1234 })

    expect(result).toEqual({ completed: true, games: 2, trainable: 2, unknownSide: 0, failed: 0, created: 8, deleted: 0 })
    const cards = await store.listCards()
    expect(cards.map((card) => card.id)).toEqual(drillIds(scandinavian(), scotch()))
    for (const card of cards) {
      expect(card).toMatchObject({ dueAt: 1234, createdAt: 1234, reviews: 0, intervalDays: 0 })
      expect(card.id).toBe(`${card.kind}:${card.gameId}:${card.ply}`)
    }
  })

  it('gives new cards the date of their game, and leaves cards made without one alone', async () => {
    const dated = scandinavian()
    await seed(dated)
    const [first] = drillIds(dated)
    const [kind, gameId, ply] = first.split(':')
    const old = newCard({ id: first, kind: kind as ReviewCard['kind'], gameId, ply: Number(ply) }, 5)
    await store.putCards([old])

    await syncCards(store, { now: () => 1234 })

    const [kept, ...made] = await store.listCards()
    expect(kept).toEqual(old)
    expect(made.map((card) => card.playedAt)).toEqual(made.map(() => dated.game.playedAt))
    expect(made).toHaveLength(4)
  })

  it('makes no cards for games that are not analysed, failed, or have no known user colour', async () => {
    const failed = scholars()
    await store.addGames([scotch().game, scandinavian('unknown').game, failed.game])
    await store.saveAnalysis(scandinavian('unknown').analysis, 0, scandinavian('unknown').mistakes)
    await store.saveAnalysis({ ...failed.analysis, evals: [], error: 'The moves cannot be replayed' }, 0, [])

    const result = await syncCards(store)

    expect(result).toEqual({ completed: true, games: 3, trainable: 0, unknownSide: 1, failed: 0, created: 0, deleted: 0 })
    expect(await store.countCards()).toBe(0)
  })

  it('leaves existing cards exactly as they are', async () => {
    await seed(scandinavian())
    await syncCards(store, { now: () => 1000 })
    const [first, ...others] = await store.listCards()
    const answered = review(review(first, false, 2000), true, 3000)
    await store.putCards([answered])
    const put = vi.spyOn(store, 'changeGameCards')

    // A changed version makes the next run go through the game again.
    await store.setSetting(DETAILS_SETTING, 'other')
    const result = await syncCards(store, { now: () => 9000 })

    expect(result).toMatchObject({ completed: true, created: 0, deleted: 0 })
    expect(await store.listCards()).toEqual([answered, ...others])
    expect(put).not.toHaveBeenCalled()
  })

  it('adds only the missing cards of a game', async () => {
    await seed(scandinavian())
    await syncCards(store, { now: () => 1000 })
    const before = await store.listCards()
    await store.deleteCards([before[0].id])
    await store.deleteSetting(SYNC_SETTING)

    const result = await syncCards(store, { now: () => 2000 })

    expect(result).toMatchObject({ created: 1, deleted: 0 })
    const after = await store.listCards()
    expect(after.slice(1)).toEqual(before.slice(1))
    expect(after[0]).toEqual({ ...before[0], dueAt: 2000, createdAt: 2000 })
  })

  it('deletes cards that have no drill', async () => {
    await seed(scandinavian(), scotch('unknown'))
    // In an analysed game, in a game without a known colour, and in no stored game.
    await store.putCards([strayCard('scandi01', 3), strayCard('scotch01'), strayCard('gone')])

    const result = await syncCards(store)

    expect(result).toMatchObject({ completed: true, created: 5, deleted: 3 })
    expect(await cardIds()).toEqual(drillIds(scandinavian()))
  })

  it('deletes the cards of a stored game that has no analysis', async () => {
    await seed(scandinavian())
    await syncCards(store)
    await store.addGames([scotch().game])
    await store.putCards([strayCard('scotch01')])

    // The game is stored but has no analysis, so it gives no drills.
    expect(await syncCards(store)).toMatchObject({ created: 0, deleted: 1 })
    expect(await cardIds()).toEqual(drillIds(scandinavian()))
  })

  it('puts right the cards of a game that was gone through before, and of no other', async () => {
    await seed(scandinavian(), scotch())
    await syncCards(store, { now: () => 1000 })
    const cards = await store.listCards()
    const mistakes = vi.spyOn(store, 'readGameRecords')

    // A card too many in one game, a card missing in the other.
    await store.putCards([strayCard('scandi01', 3)])
    expect(await syncCards(store)).toMatchObject({ created: 0, deleted: 1 })
    expect(mistakes.mock.calls).toEqual([['scandi01']])
    const missing = cards.find((card) => card.gameId === 'scotch01') as ReviewCard
    await store.deleteCards([missing.id])
    expect(await syncCards(store, { now: () => 1000 })).toMatchObject({ created: 1, deleted: 0 })
    expect(mistakes.mock.calls).toEqual([['scandi01'], ['scotch01']])

    expect(await store.listCards()).toEqual(cards)
  })

  it('goes on with the other games when the drills of one cannot be built', async () => {
    await seed(scandinavian(), scotch(), scholars())
    await store.putCards([strayCard('scotch01', 3), strayCard('gone')])
    const build: typeof buildDrills = (game, analysis, mistakes) => {
      if (game.id === 'scotch01') throw new Error('no such piece')
      return buildDrills(game, analysis, mistakes)
    }

    const result = await syncCards(store, { build })

    // The other games are done and the cards of no game are cleared. The broken game keeps its cards.
    expect(result).toMatchObject({ completed: true, trainable: 3, failed: 1, created: 8, deleted: 1 })
    expect(await cardIds()).toEqual([...drillIds(scandinavian(), scholars()), 'find-better-move:scotch01:3'].sort())

    // It is tried again by the next run.
    expect(await syncCards(store)).toMatchObject({ completed: true, failed: 0, created: 3, deleted: 1 })
    expect(await cardIds()).toEqual(drillIds(scandinavian(), scotch(), scholars()))
  })

  it('does nothing the second time and does not build the drills again', async () => {
    await seed(scandinavian(), scotch())
    await syncCards(store, { now: () => 1000 })
    const cards = await store.listCards()
    const mistakes = vi.spyOn(store, 'readGameRecords')

    const result = await syncCards(store, { now: () => 2000 })

    expect(result).toEqual({ completed: true, games: 2, trainable: 2, unknownSide: 0, failed: 0, created: 0, deleted: 0 })
    expect(await store.listCards()).toEqual(cards)
    expect(mistakes).not.toHaveBeenCalled()
  })

  it('goes through a game again when a new analysis flags other moves', async () => {
    const fixture = scandinavian()
    await seed(fixture, scotch())
    await syncCards(store)
    const mistakes = vi.spyOn(store, 'readGameRecords')

    // One flagged move more, on a move without a card: the cards are as they
    // were, and the game is gone through again all the same.
    const cardsBefore = await cardIds()
    const extra = { ...fixture.mistakes[0], ply: 10, color: 'w' as const, severity: 'inaccuracy' as const, labels: [] }
    await store.saveAnalysis(
      { ...fixture.analysis, analysedAt: fixture.analysis.analysedAt + 2 },
      0,
      [...fixture.mistakes, extra],
    )
    expect(await cardIds()).toEqual(cardsBefore)
    await syncCards(store)
    expect(mistakes.mock.calls).toEqual([['scandi01']])
    await syncCards(store)
    expect(mistakes.mock.calls).toEqual([['scandi01']])
    mistakes.mockClear()

    // One flagged move fewer: the store drops its cards, and the game is gone through again.
    const fewer = fixture.mistakes.filter((mistake) => mistake.ply !== 24)
    await store.saveAnalysis({ ...fixture.analysis, analysedAt: fixture.analysis.analysedAt + 3 }, 0, fewer)
    await syncCards(store)
    expect(mistakes.mock.calls).toEqual([['scandi01']])
    expect(await cardIds()).toEqual(
      [...buildDrills(fixture.game, fixture.analysis, fewer).map((drill) => drill.id), ...drillIds(scotch())].sort(),
    )
  })

  it('goes through a game again when a new analysis flags the same moves with other best moves or labels', async () => {
    const fixture = scandinavian()
    await seed(fixture, scotch())
    await ageAnalyses()
    await syncCards(store)
    const before = await cardIds()
    const id = 'find-better-move:scandi01:20'
    expect(before).toContain(id)
    const trained = review((await store.getCard('find-better-move:scandi01:24'))!, true, 2000)
    await store.putCards([trained])
    const build = vi.fn(buildDrills)
    expect(await syncCards(store, { build })).toMatchObject({ created: 0, deleted: 0 })
    expect(build).not.toHaveBeenCalled()

    // The same plies, but move 20 has no best move any more and so no such drill.
    const changed = fixture.mistakes.map((mistake) => (mistake.ply === 20 ? { ...mistake, bestMove: undefined } : mistake))
    await store.saveAnalysis({ ...fixture.analysis, analysedAt: 7 }, 0, changed)
    expect(await cardIds()).toEqual(before)
    await syncCards(store, { build })
    expect(build).toHaveBeenCalledTimes(1)
    expect(await cardIds()).toEqual(before.filter((each) => each !== id))
    expect(await store.getCard(trained.id)).toEqual(trained)

    // And back again.
    await store.saveAnalysis({ ...fixture.analysis, analysedAt: 8 }, 0, fixture.mistakes)
    await syncCards(store, { build })
    expect(await cardIds()).toEqual(before)
    await syncCards(store, { build })
    expect(build).toHaveBeenCalledTimes(2)
  })

  it('keeps a trained card when the game is analysed again and the same move is flagged', async () => {
    const game = storedGame({ userColor: 'black' })
    await store.addGames([game])
    const analyse = () =>
      runAnalysisQueue({ store, createEngine: async () => fakeEngine(scholarsMateScript), classify: classifyMistake })
    await analyse()
    await syncCards(store, { now: () => 1000 })
    const [first, ...others] = await store.listCards()
    const trained = review(first, true, 2000)
    await store.putCards([trained])
    await ageAnalyses()

    expect(await analyse()).toMatchObject({ done: 1, skipped: 0 })
    expect(await syncCards(store, { now: () => 3000 })).toMatchObject({ trainable: 1, created: 0, deleted: 0 })

    expect(await store.listCards()).toEqual([trained, ...others])
  })

  it('goes through every game again when the mistake labels get a new version', async () => {
    await seed(scandinavian(), scotch())
    await syncCards(store)
    const mistakes = vi.spyOn(store, 'readGameRecords')

    await store.setSetting(DETAILS_SETTING, 'next')
    await syncCards(store)

    expect(mistakes).toHaveBeenCalledTimes(2)
  })

  it('goes through every game again when the rules for building drills get a new version', async () => {
    await seed(scandinavian(), scotch())
    await syncCards(store, { now: () => 1000 })
    const recorded = JSON.parse((await store.getSetting(SYNC_SETTING)) as string) as { stamp: string }
    expect(recorded.stamp).toBe(`${SYNC_VERSION}|`)
    // What an older version of the app left behind: its own record that every
    // game is done, a card for a drill the new rules no longer build, an
    // answered card whose drill still exists, and no card for a new drill.
    const [kept, gone, ...others] = await store.listCards()
    const answered = review(kept, true, 2000)
    await store.putCards([answered, strayCard('scandi01', 6), strayCard('scotch01', 3)])
    await store.deleteCards([gone.id])
    await store.setSetting(SYNC_SETTING, JSON.stringify({ ...recorded, stamp: `${Number(SYNC_VERSION) - 1}|` }))
    const mistakes = vi.spyOn(store, 'readGameRecords')

    const result = await syncCards(store, { now: () => 3000 })

    expect(result).toMatchObject({ completed: true, created: 1, deleted: 2 })
    expect(mistakes).toHaveBeenCalledTimes(2)
    expect(await store.listCards()).toEqual([answered, { ...gone, dueAt: 3000, createdAt: 3000 }, ...others])
    // The new version is recorded, so the next run skips the games again.
    expect(JSON.parse((await store.getSetting(SYNC_SETTING)) as string)).toMatchObject({ stamp: `${SYNC_VERSION}|` })
    await syncCards(store)
    expect(mistakes).toHaveBeenCalledTimes(2)
  })

  it('ignores a progress record it cannot read', async () => {
    await seed(scandinavian())
    await store.setSetting(SYNC_SETTING, '{not json')

    expect(await syncCards(store)).toMatchObject({ completed: true, created: 5 })
  })

  it('never runs twice at the same time on one store', async () => {
    await seed(scandinavian(), scotch(), scholars(), legals())
    let active = 0
    let most = 0
    const options = {
      now: () => 1000,
      onStart: () => {
        most = Math.max(most, ++active)
      },
      // Really gives the other runs a chance to start.
      pause: () => new Promise<void>((resolve) => setTimeout(resolve, 1)),
    }
    const first = syncCards(store, options)
    await vi.waitFor(() => expect(active).toBe(1))
    // Both arrive while the first run is at work, and share the run that follows it.
    const second = syncCards(store, options)
    const third = syncCards(store, options)
    expect(third).toBe(second)
    expect(second).not.toBe(first)
    void first.finally(() => active--)
    void second.finally(() => active--)
    const results = await Promise.all([first, second])

    expect(most).toBe(1)
    expect(results.map((result) => result.created)).toEqual([13, 0])
    const cards = await store.listCards()
    expect(cards.map((card) => card.id)).toEqual(drillIds(scandinavian(), scotch(), scholars(), legals()))
    expect(cards.every((card) => card.createdAt === 1000)).toBe(true)
  })

  it('starts a run after the one under way, so that it sees what changed meanwhile', async () => {
    await seed(scandinavian())
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const first = syncCards(store, { pause: () => gate })
    // The first run is at its only game when the second game arrives.
    await vi.waitFor(async () => expect(await store.countCards()).toBe(5))
    await seed(scotch())
    const second = syncCards(store)
    release()

    expect(await first).toMatchObject({ games: 1, created: 5 })
    expect(await second).toMatchObject({ games: 2, created: 3 })
  })

  it('stops between two games and continues the next time', async () => {
    await seed(scandinavian(), scotch(), scholars())
    const controller = new AbortController()
    const mistakes = vi.spyOn(store, 'readGameRecords')
    await store.putCards([strayCard('gone')])

    const stopped = await syncCards(store, { signal: controller.signal, pause: async () => controller.abort() })

    expect(stopped).toMatchObject({ completed: false, trainable: 1 })
    expect(mistakes).toHaveBeenCalledTimes(1)
    // Cards of other games are only cleared by a run that saw every game.
    expect(await store.getCard('find-better-move:gone:1')).toBeDefined()

    const finished = await syncCards(store)
    expect(finished).toMatchObject({ completed: true, games: 3, trainable: 3, deleted: 1 })
    expect(stopped.created + finished.created).toBe(11)
    // The game done by the stopped run was not gone through again.
    expect(mistakes.mock.calls.map(([id]) => id).sort()).toEqual(['gone', 'scandi01', 'scholar1', 'scotch01'])
    expect(await cardIds()).toEqual(drillIds(scandinavian(), scotch(), scholars()))
  })

  it('does nothing when it is stopped before it starts', async () => {
    await seed(scandinavian())
    const controller = new AbortController()
    controller.abort()

    expect(await syncCards(store, { signal: controller.signal })).toMatchObject({ completed: false, games: 0 })
    expect(await store.countCards()).toBe(0)
  })

  it('lets the latest caller decide about a run that is shared', async () => {
    await seed(scandinavian())
    const gone = new AbortController()
    const first = syncCards(store, { signal: gone.signal })
    gone.abort()
    // What React StrictMode does: the same request again from the mount that stays.
    const second = syncCards(store)

    expect(second).toBe(first)
    expect(await second).toMatchObject({ completed: true, created: 5 })
  })

  it('reports a storage error and can run again', async () => {
    await seed(scandinavian())
    vi.spyOn(store, 'changeGameCards').mockRejectedValueOnce(new Error('disk is full'))

    await expect(syncCards(store)).rejects.toThrow('disk is full')
    expect(await syncCards(store)).toMatchObject({ completed: true, created: 5 })
  })

  /** What the session shows for the stored cards: the ids that have a drill. */
  async function askable(): Promise<string[]> {
    const load = createDrillLoader(store)
    const cards = await store.listCards()
    const loaded = await Promise.all(cards.map((card) => load(card)))
    return cards.filter((_, index) => loaded[index] !== undefined).map((card) => card.id)
  }

  it('keeps every practised card whose question still holds, and each of them has a drill', async () => {
    const fixture = scandinavian()
    await seed(fixture)
    await syncCards(store, { now: () => 1000 })
    const cards = await store.listCards()
    const safe = cards.find((card) => card.kind === 'safe-or-blunder' && card.ply !== 20)!
    const practised = cards.map((card) => review(card, true, 2000))
    await store.putCards(practised)

    // The new analysis thinks less of both mistakes and gives them no label,
    // and finds a mistake right after the safe move, which is not picked now.
    const extra = { ...fixture.mistakes[0], ply: safe.ply + 2, color: 'w' as const, severity: 'mistake' as const, labels: [] }
    const mistakes = [
      ...fixture.mistakes.filter((mistake) => mistake.ply !== extra.ply).map((mistake) => ({
        ...mistake,
        severity: 'inaccuracy' as const,
        labels: mistake.ply === 20 ? mistake.labels : [],
      })),
      extra,
    ]
    const analysis = { ...fixture.analysis, analysedAt: 7 }
    expect(buildDrills(fixture.game, analysis, mistakes)).toEqual([])
    await store.saveAnalysis(analysis, 0, mistakes)
    expect(await syncCards(store, { now: () => 3000 })).toMatchObject({ created: 0, deleted: 0 })

    expect(await store.listCards()).toEqual(practised)
    expect(await askable()).toEqual(practised.map((card) => card.id))
    // Going through the game once more changes nothing.
    await store.setSetting(DETAILS_SETTING, 'next')
    expect(await syncCards(store)).toMatchObject({ created: 0, deleted: 0 })
  })

  it('does not keep a card that was never practised', async () => {
    const fixture = scandinavian()
    await seed(fixture)
    await syncCards(store)
    await store.saveAnalysis(
      { ...fixture.analysis, analysedAt: 7 },
      0,
      fixture.mistakes.map((mistake) => ({ ...mistake, severity: 'inaccuracy', labels: [] })),
    )
    await syncCards(store)
    expect(await store.listCards()).toEqual([])
  })

  it('deletes a practised card whose move is not a mistake any more', async () => {
    const fixture = scandinavian()
    await seed(fixture)
    await syncCards(store)
    await store.putCards((await store.listCards()).map((card) => review(card, true, 2000)))
    await store.saveAnalysis(
      { ...fixture.analysis, analysedAt: 7 },
      0,
      fixture.mistakes.filter((mistake) => mistake.ply !== 24),
    )
    await syncCards(store)
    const left = await cardIds()
    expect(left).toContain('find-better-move:scandi01:20')
    expect(left.filter((id) => id.endsWith(':24'))).toEqual([])
  })

  it('leaves a game alone that gets another analysis and cards while its drills are built', async () => {
    const fixture = scandinavian()
    await seed(fixture)
    const restored = { ...newCard({ ...strayCard('scandi01', 20) }, 1), reviews: 4 }
    let overlap = true
    const build: typeof buildDrills = (...args) => (overlap ? [] : buildDrills(...args))
    // The other write lands between the read and the write of the sync.
    const change = store.changeGameCards.bind(store)
    vi.spyOn(store, 'changeGameCards').mockImplementationOnce(async (...args) => {
      await store.saveAnalysis({ ...fixture.analysis, analysedAt: 9 }, 0, fixture.mistakes)
      await store.putCards([restored])
      return change(...args)
    })
    await store.putCards([strayCard('scandi01', 20)])
    expect(await syncCards(store, { build })).toMatchObject({ completed: true, created: 0, deleted: 0 })
    expect(await store.listCards()).toEqual([restored])

    overlap = false
    await syncCards(store, { build })
    expect(await cardIds()).toEqual(drillIds(fixture))
    expect(await store.getCard(restored.id)).toEqual(restored)
  })
})
