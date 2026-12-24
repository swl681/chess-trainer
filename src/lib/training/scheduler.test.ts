// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  EASE_PENALTY,
  MATURE_INTERVAL_DAYS,
  MAX_INTERVAL_DAYS,
  MIN_EASE,
  RETRY_MINUTES,
  START_EASE,
  dueReviews,
  isDue,
  isNew,
  newCard,
  nextNewCard,
  review,
  summarise,
} from './scheduler'
import type { DrillKind, ReviewCard } from './types'

const MINUTE = 60_000
const DAY = 86_400_000
/** A fixed starting time: 1 December 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 11, 1, 12)

function fresh(kind: DrillKind = 'find-better-move', gameId = 'g', ply = 7, now = T0): ReviewCard {
  return newCard({ id: `${kind}:${gameId}:${ply}`, kind, gameId, ply }, now)
}

/** A card that was answered before, with the given fields. */
function seen(id: string, fields: Partial<ReviewCard> = {}): ReviewCard {
  return { ...fresh(), id, reviews: 1, streak: 1, intervalDays: 1, lastReviewedAt: T0, ...fields }
}

/** Answers the card correctly `times` times, each answer at the moment the card falls due. */
function correctOnTime(card: ReviewCard, times: number): ReviewCard {
  let current = card
  for (let i = 0; i < times; i++) current = review(current, true, current.dueAt)
  return current
}

describe('newCard', () => {
  it('is due at once with no history', () => {
    expect(fresh('spot-threat', 'abc', 12)).toEqual({
      id: 'spot-threat:abc:12',
      kind: 'spot-threat',
      gameId: 'abc',
      ply: 12,
      dueAt: T0,
      intervalDays: 0,
      ease: 2.5,
      streak: 0,
      lapses: 0,
      reviews: 0,
      createdAt: T0,
    })
    expect(START_EASE).toBe(2.5)
    expect(isDue(fresh(), T0)).toBe(true)
    expect(isNew(fresh())).toBe(true)
  })

  it('copies only the fields of a card from a whole drill', () => {
    const drill = { id: 'x', kind: 'spot-threat' as const, gameId: 'g', ply: 3, fen: 'fen', threats: ['a1a2'] }
    expect(Object.keys(newCard(drill, T0)).sort()).toEqual(
      ['createdAt', 'dueAt', 'ease', 'gameId', 'id', 'intervalDays', 'kind', 'lapses', 'ply', 'reviews', 'streak'].sort(),
    )
  })
})

describe('newCard with the date of its game', () => {
  it('keeps the date, also when it is not known', () => {
    const drill = { id: 'x', kind: 'spot-threat' as const, gameId: 'g', ply: 3 }
    expect(newCard(drill, T0, T0 - DAY).playedAt).toBe(T0 - DAY)
    expect(newCard(drill, T0, 0).playedAt).toBe(0)
    expect(review(newCard(drill, T0, T0 - DAY), true, T0).playedAt).toBe(T0 - DAY)
  })
})

describe('review, correct answers', () => {
  it('schedules the first correct answer one day out', () => {
    const card = review(fresh(), true, T0 + 5 * MINUTE)
    expect(card).toEqual({
      ...fresh(),
      streak: 1,
      reviews: 1,
      intervalDays: 1,
      dueAt: T0 + 5 * MINUTE + DAY,
      lastReviewedAt: T0 + 5 * MINUTE,
    })
  })

  it('schedules the second correct answer three days out', () => {
    const first = review(fresh(), true, T0)
    const second = review(first, true, first.dueAt)
    expect(second).toMatchObject({ streak: 2, reviews: 2, intervalDays: 3, dueAt: T0 + DAY + 3 * DAY })
  })

  it('multiplies the interval by the ease from the third correct answer on', () => {
    const second = correctOnTime(fresh(), 2)
    const third = review(second, true, second.dueAt)
    // 3 days times 2.5 is 7.5, rounded to 8.
    expect(third).toMatchObject({ streak: 3, intervalDays: 8, dueAt: second.dueAt + 8 * DAY })
    const fourth = review(third, true, third.dueAt)
    expect(fourth).toMatchObject({ streak: 4, intervalDays: 20, dueAt: third.dueAt + 20 * DAY })
    expect(review(fourth, true, fourth.dueAt)).toMatchObject({ streak: 5, intervalDays: 50 })
  })

  it('uses the ease of the card, not the starting ease', () => {
    const card = seen('a', { streak: 2, intervalDays: 10, ease: 1.3 })
    expect(review(card, true, T0)).toMatchObject({ intervalDays: 13, ease: 1.3, dueAt: T0 + 13 * DAY })
  })

  it('leaves the ease and the lapses alone', () => {
    const card = seen('a', { ease: 1.9, lapses: 4, streak: 2, intervalDays: 3 })
    expect(review(card, true, T0)).toMatchObject({ ease: 1.9, lapses: 4 })
  })

  it('never schedules further out than the cap', () => {
    expect(MAX_INTERVAL_DAYS).toBe(180)
    const below = review(seen('a', { streak: 5, intervalDays: 71 }), true, T0)
    expect(below.intervalDays).toBe(178)
    const at = review(seen('a', { streak: 5, intervalDays: 72 }), true, T0)
    expect(at.intervalDays).toBe(180)
    const above = review(seen('a', { streak: 5, intervalDays: 100 }), true, T0)
    expect(above).toMatchObject({ intervalDays: 180, dueAt: T0 + 180 * DAY })
    // A card at the cap stays there.
    expect(review(above, true, above.dueAt)).toMatchObject({ intervalDays: 180, streak: 7 })
  })

  it('always lengthens the interval, even at the lowest ease', () => {
    let card = seen('a', { streak: 2, intervalDays: 3, ease: MIN_EASE })
    for (let i = 0; i < 12; i++) {
      const next = review(card, true, card.dueAt)
      expect(next.intervalDays).toBeGreaterThan(card.intervalDays)
      card = next
    }
  })

  it('does not punish a correct answer given long after the due date', () => {
    const second = correctOnTime(fresh(), 2)
    const onTime = review(second, true, second.dueAt)
    const late = review(second, true, second.dueAt + 40 * DAY)
    expect(late.intervalDays).toBe(onTime.intervalDays)
    expect(late).toMatchObject({ streak: 3, ease: 2.5, lapses: 0, dueAt: second.dueAt + 40 * DAY + 8 * DAY })
    // The next interval is counted from the answer, not from the old due date.
    expect(late.dueAt - late.lastReviewedAt!).toBe(8 * DAY)
  })

  it('treats an answer given before the due date like any other', () => {
    const first = review(fresh(), true, T0)
    const early = review(first, true, T0 + MINUTE)
    expect(early).toMatchObject({ streak: 2, intervalDays: 3, dueAt: T0 + MINUTE + 3 * DAY })
  })
})

describe('review, wrong answers', () => {
  it('brings the card back within the session and counts a lapse', () => {
    expect(RETRY_MINUTES).toBe(10)
    const card = correctOnTime(fresh(), 3)
    const failed = review(card, false, card.dueAt)
    expect(failed).toEqual({
      ...card,
      streak: 0,
      lapses: 1,
      reviews: 4,
      ease: 2.3,
      intervalDays: 0,
      dueAt: card.dueAt + 10 * MINUTE,
      lastReviewedAt: card.dueAt,
    })
    expect(isDue(failed, card.dueAt + 10 * MINUTE - 1)).toBe(false)
    expect(isDue(failed, card.dueAt + 10 * MINUTE)).toBe(true)
  })

  it('handles a wrong first answer on a new card', () => {
    expect(review(fresh(), false, T0)).toMatchObject({
      streak: 0,
      lapses: 1,
      reviews: 1,
      ease: 2.3,
      intervalDays: 0,
      dueAt: T0 + 10 * MINUTE,
    })
  })

  it('lowers the ease a little each time, down to the floor and no further', () => {
    expect(EASE_PENALTY).toBe(0.2)
    expect(MIN_EASE).toBe(1.3)
    let card = fresh()
    const eases: number[] = []
    for (let i = 0; i < 9; i++) {
      card = review(card, false, T0 + i * DAY)
      eases.push(card.ease)
    }
    expect(eases).toEqual([2.3, 2.1, 1.9, 1.7, 1.5, 1.3, 1.3, 1.3, 1.3])
    expect(card.lapses).toBe(9)
    // Just above the floor: the penalty is cut short at the floor.
    expect(review(seen('a', { ease: 1.4 }), false, T0).ease).toBe(1.3)
  })

  it('starts the intervals again after a lapse, and grows more slowly', () => {
    const failed = review(correctOnTime(fresh(), 4), false, T0)
    const first = review(failed, true, failed.dueAt)
    expect(first).toMatchObject({ streak: 1, intervalDays: 1, ease: 2.3, lapses: 1 })
    const second = review(first, true, first.dueAt)
    expect(second.intervalDays).toBe(3)
    // 3 days times 2.3 is 6.9, rounded to 7, where a card that never lapsed gets 8.
    expect(review(second, true, second.dueAt).intervalDays).toBe(7)
  })
})

describe('review', () => {
  it('returns a new card and leaves the given one unchanged', () => {
    const card = Object.freeze(correctOnTime(fresh(), 2))
    const copy = { ...card }
    const right = review(card, true, card.dueAt)
    const wrong = review(card, false, card.dueAt)
    expect(right).not.toBe(card)
    expect(wrong).not.toBe(card)
    expect(card).toEqual(copy)
  })

  it('counts every answer and remembers when the last one was given', () => {
    let card = fresh()
    const answers = [true, false, false, true, true]
    answers.forEach((correct, i) => (card = review(card, correct, T0 + i * DAY)))
    expect(card).toMatchObject({ reviews: 5, lapses: 2, streak: 2, lastReviewedAt: T0 + 4 * DAY })
    // The identity of the card never changes.
    expect(card).toMatchObject({ id: fresh().id, kind: 'find-better-move', gameId: 'g', ply: 7, createdAt: T0 })
  })

  it('follows a card through several weeks of practice', () => {
    const log: [answeredAt: number, correct: boolean, interval: number, ease: number, streak: number, dueAt: number][] = []
    let card = fresh()
    const answer = (at: number, correct: boolean) => {
      expect(isDue(card, at)).toBe(true)
      card = review(card, correct, at)
      log.push([at - T0, correct, card.intervalDays, card.ease, card.streak, card.dueAt - T0])
    }

    answer(T0, false) // Day 0: wrong the first time.
    answer(T0 + 10 * MINUTE, true) // Same session, ten minutes later.
    answer(T0 + DAY + 10 * MINUTE, true) // Day 1, on time.
    answer(T0 + 6 * DAY, true) // Day 6, two days late.
    answer(T0 + 13 * DAY, false) // Day 13: forgotten.
    answer(T0 + 13 * DAY + 15 * MINUTE, true) // Same session.
    answer(T0 + 15 * DAY, true) // Day 15, a day late.
    answer(T0 + 18 * DAY, true) // Day 18, on time.

    expect(log).toEqual([
      [0, false, 0, 2.3, 0, 10 * MINUTE],
      [10 * MINUTE, true, 1, 2.3, 1, DAY + 10 * MINUTE],
      [DAY + 10 * MINUTE, true, 3, 2.3, 2, 4 * DAY + 10 * MINUTE],
      [6 * DAY, true, 7, 2.3, 3, 13 * DAY],
      [13 * DAY, false, 0, 2.1, 0, 13 * DAY + 10 * MINUTE],
      [13 * DAY + 15 * MINUTE, true, 1, 2.1, 1, 14 * DAY + 15 * MINUTE],
      [15 * DAY, true, 3, 2.1, 2, 18 * DAY],
      [18 * DAY, true, 6, 2.1, 3, 24 * DAY],
    ])
    expect(card).toMatchObject({ reviews: 8, lapses: 2, lastReviewedAt: T0 + 18 * DAY })
    expect(isDue(card, T0 + 24 * DAY - 1)).toBe(false)
  })
})

describe('isDue', () => {
  it('is true from the due time on', () => {
    const card = seen('a', { dueAt: T0 })
    expect(isDue(card, T0 - 1)).toBe(false)
    expect(isDue(card, T0)).toBe(true)
    expect(isDue(card, T0 + 1)).toBe(true)
  })
})

const ids = (cards: ReviewCard[]) => cards.map((card) => card.id)

describe('dueReviews', () => {
  it('puts the most overdue cards first and leaves out what is not due', () => {
    const cards = [
      seen('b', { dueAt: T0 - DAY }),
      seen('later', { dueAt: T0 + 1 }),
      seen('c', { dueAt: T0 }),
      seen('a', { dueAt: T0 - 3 * DAY }),
    ]
    expect(ids(dueReviews(cards, T0))).toEqual(['a', 'b', 'c'])
    expect(dueReviews([], T0)).toEqual([])
  })

  it('orders cards due at the same moment by id, whatever order they arrive in', () => {
    const cards = [seen('m'), seen('B'), seen('z'), seen('a')].map((card) => ({ ...card, dueAt: T0 - DAY }))
    const before = structuredClone(cards)
    expect(ids(dueReviews(cards, T0))).toEqual(['B', 'a', 'm', 'z'])
    expect(ids(dueReviews([...cards].reverse(), T0))).toEqual(['B', 'a', 'm', 'z'])
    expect(cards).toEqual(before)
  })

  it('counts a card that was answered wrongly as a review, and a new card not', () => {
    const failed = review(fresh('spot-threat', 'g', 9), false, T0)
    const cards = [fresh('find-better-move', 'g', 1), failed]
    expect(dueReviews(cards, T0 + 9 * MINUTE)).toEqual([])
    expect(dueReviews(cards, T0 + 10 * MINUTE)).toEqual([failed])
  })
})

describe('nextNewCard', () => {
  /** A new card of a game played `days` days ago. The cards of older games were made last. */
  const played = (days: number, kind: DrillKind = 'find-better-move', gameId = `d${days}`, ply = 7) =>
    newCard({ id: `${kind}:${gameId}:${ply}`, kind, gameId, ply }, T0 - DAY + days, T0 - days * DAY)

  /** Takes the cards one after the other. */
  function order(cards: ReviewCard[]): string[] {
    const taken: ReviewCard[] = []
    for (;;) {
      const next = nextNewCard(
        cards.filter((card) => !taken.includes(card)),
        T0,
        taken,
      )
      if (!next) return ids(taken)
      taken.push(next)
    }
  }

  it('takes the newest game first and games without a date last', () => {
    const undated = fresh('find-better-move', 'undated', 1)
    const zero = { ...fresh('find-better-move', 'zero', 1), playedAt: 0 }
    const cards = [undated, played(400), played(2), zero, played(0), played(30), played(3)]
    const expected = ['d0:7', 'd2:7', 'd3:7', 'd30:7', 'd400:7', 'undated:1', 'zero:1'].map((id) => `find-better-move:${id}`)
    expect(order(cards)).toEqual(expected)
    expect(order([...cards].reverse())).toEqual(expected)
  })

  it('orders cards of games with the same date by game, then ply', () => {
    const cards = [['g2', 4], ['g1', 20], ['g1', 3]].map(([game, ply]) =>
      played(1, 'find-better-move', game as string, ply as number),
    )
    expect(order(cards)).toEqual(['find-better-move:g1:3', 'find-better-move:g1:20', 'find-better-move:g2:4'])
  })

  it('lets the kinds take turns within a week', () => {
    const cards = [
      played(1, 'safe-or-blunder'),
      played(2, 'safe-or-blunder'),
      played(3, 'find-better-move'),
      played(4, 'find-better-move'),
      played(5, 'find-better-move'),
      played(6, 'spot-threat'),
    ]
    expect(order(cards)).toEqual([
      'find-better-move:d3:7',
      'spot-threat:d6:7',
      'safe-or-blunder:d1:7',
      'find-better-move:d4:7',
      'safe-or-blunder:d2:7',
      'find-better-move:d5:7',
    ])
  })

  it('does not go to older weeks for a kind that has run out in the newest one', () => {
    const cards = [played(1), played(2), played(3), played(8, 'spot-threat'), played(200, 'safe-or-blunder')]
    expect(order(cards)).toEqual([
      'find-better-move:d1:7',
      'find-better-move:d2:7',
      'find-better-move:d3:7',
      'spot-threat:d8:7',
      'safe-or-blunder:d200:7',
    ])
  })

  it('takes a game dated in the future as one of this week', () => {
    expect(order([played(1), played(-1)])).toEqual(['find-better-move:d-1:7', 'find-better-move:d1:7'])
  })

  it('passes over answered cards and cards that are not due yet', () => {
    expect(nextNewCard([seen('a'), fresh('spot-threat', 'g', 1, T0 + 1)], T0)).toBeUndefined()
    expect(nextNewCard([], T0)).toBeUndefined()
  })
})

describe('summarise', () => {
  it('counts nothing for no cards', () => {
    expect(summarise([], T0)).toEqual({ total: 0, due: 0, new: 0, learning: 0, mature: 0 })
  })

  it('counts cards by state', () => {
    expect(MATURE_INTERVAL_DAYS).toBe(21)
    const cards = [
      fresh('find-better-move', 'g', 1),
      fresh('find-better-move', 'g', 2),
      // Answered wrongly and waiting: learning, not due yet.
      review(fresh('find-better-move', 'g', 3), false, T0),
      seen('learning-due', { intervalDays: 3, dueAt: T0 }),
      seen('learning-not-due', { intervalDays: 20, dueAt: T0 + 1 }),
      seen('mature-due', { intervalDays: 21, dueAt: T0 - DAY }),
      seen('mature-not-due', { intervalDays: 180, dueAt: T0 + 90 * DAY }),
    ]
    expect(summarise(cards, T0)).toEqual({ total: 7, due: 2, new: 2, learning: 3, mature: 2 })
    expect(summarise(cards, T0 + 10 * MINUTE)).toEqual({ total: 7, due: 4, new: 2, learning: 3, mature: 2 })
  })
})
