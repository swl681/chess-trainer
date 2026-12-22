// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { DrillKind } from '../training/types'
import { DAY_MS, card, deepFreeze } from './testHelpers'
import { training } from './training'

const NOW = 100 * DAY_MS

describe('training', () => {
  it('gives zeros and no success rate without cards', () => {
    expect(training([], NOW)).toEqual({
      summary: { total: 0, due: 0, new: 0, learning: 0, mature: 0 },
      kinds: [
        { key: 'find-better-move', label: 'Find a better move', cards: 0, answered: 0, answers: 0, lapses: 0 },
        { key: 'spot-threat', label: 'Spot the threat', cards: 0, answered: 0, answers: 0, lapses: 0 },
        { key: 'safe-or-blunder', label: 'Safe or blunder', cards: 0, answered: 0, answers: 0, lapses: 0 },
      ],
      answers: 0,
      lapses: 0,
      reviewedLast7Days: 0,
    })
  })

  it('counts the cards by state, by kind and by when they were last answered', () => {
    const cards = deepFreeze([
      // Answered 4 times with one lapse, due a moment ago.
      card('a', { reviews: 4, lapses: 1, intervalDays: 3, dueAt: NOW - 1, lastReviewedAt: NOW - 2 * DAY_MS }),
      // Never answered.
      card('b'),
      // Answered wrongly twice, exactly 7 days ago, and not due.
      card('c', { kind: 'spot-threat', reviews: 2, lapses: 2, dueAt: NOW + 1, lastReviewedAt: NOW - 7 * DAY_MS }),
      // Mature, not due, last answered a moment more than 7 days ago.
      card('d', {
        kind: 'spot-threat',
        reviews: 6,
        intervalDays: 30,
        dueAt: NOW + 5 * DAY_MS,
        lastReviewedAt: NOW - 7 * DAY_MS - 1,
      }),
    ])
    expect(training(cards, NOW)).toEqual({
      summary: { total: 4, due: 1, new: 1, learning: 2, mature: 1 },
      kinds: [
        {
          key: 'find-better-move',
          label: 'Find a better move',
          cards: 2,
          answered: 1,
          answers: 4,
          lapses: 1,
          successRate: 0.75,
        },
        {
          key: 'spot-threat',
          label: 'Spot the threat',
          cards: 2,
          answered: 2,
          answers: 8,
          lapses: 2,
          successRate: 0.75,
        },
        { key: 'safe-or-blunder', label: 'Safe or blunder', cards: 0, answered: 0, answers: 0, lapses: 0 },
      ],
      answers: 12,
      lapses: 3,
      successRate: 0.75,
      reviewedLast7Days: 2,
    })
  })

  it('gives a success rate of 0 when every answer was wrong and 1 when none was', () => {
    const stats = training(
      [card('a', { reviews: 3, lapses: 3 }), card('b', { kind: 'safe-or-blunder', reviews: 5 })],
      NOW,
    )
    expect(stats.kinds[0].successRate).toBe(0)
    expect(stats.kinds[1]).not.toHaveProperty('successRate')
    expect(stats.kinds[2].successRate).toBe(1)
    expect(stats.successRate).toBe(1 - 3 / 8)
  })

  it('keeps the success rate between 0 and 1 for a card with more lapses than answers', () => {
    expect(training([card('a', { reviews: 1, lapses: 4 })], NOW).successRate).toBe(0)
  })

  it('counts answers and lapses that are not finite numbers as 0', () => {
    const stats = training(
      [
        card('a', { reviews: Number.NaN, lapses: Number.NaN }),
        card('b', { reviews: Number.POSITIVE_INFINITY, lapses: 1 }),
        card('c', { reviews: 4, lapses: Number.NaN }),
        card('d', { reviews: 4, lapses: 2 }),
      ],
      NOW,
    )
    expect(stats.kinds[0]).toEqual({
      key: 'find-better-move',
      label: 'Find a better move',
      cards: 4,
      answered: 2,
      answers: 8,
      lapses: 3,
      successRate: 1 - 3 / 8,
    })
    expect(stats).toMatchObject({ answers: 8, lapses: 3, successRate: 1 - 3 / 8 })
  })

  it('counts a card of an unknown kind in the totals only', () => {
    const stats = training([card('a', { kind: 'new-kind' as DrillKind, reviews: 2, lapses: 1 })], NOW)
    expect(stats.summary.total).toBe(1)
    expect(stats.answers).toBe(2)
    expect(stats.kinds.map((row) => row.cards)).toEqual([0, 0, 0])
  })
})
