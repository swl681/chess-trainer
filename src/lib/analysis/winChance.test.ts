// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { forcedMateFor, winChance, winChanceFromCp } from './winChance'

describe('winChanceFromCp', () => {
  it('is even at 0 centipawns', () => {
    expect(winChanceFromCp(0)).toBe(0.5)
  })

  it('matches the Lichess curve at known points', () => {
    // Values worked out by hand from win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1).
    expect(winChanceFromCp(100)).toBeCloseTo(0.591, 3)
    expect(winChanceFromCp(300)).toBeCloseTo(0.7512, 3)
    expect(winChanceFromCp(-300)).toBeCloseTo(0.2488, 3)
    expect(winChanceFromCp(900)).toBeCloseTo(0.9649, 3)
  })

  it('is symmetric around 0', () => {
    for (const cp of [1, 37, 250, 999]) {
      expect(winChanceFromCp(cp) + winChanceFromCp(-cp)).toBeCloseTo(1, 12)
    }
  })

  it('rises with the evaluation', () => {
    expect(winChanceFromCp(50)).toBeGreaterThan(winChanceFromCp(0))
    expect(winChanceFromCp(500)).toBeGreaterThan(winChanceFromCp(499))
  })

  it('clamps centipawns to the range -1000 to 1000', () => {
    expect(winChanceFromCp(1500)).toBe(winChanceFromCp(1000))
    expect(winChanceFromCp(-5000)).toBe(winChanceFromCp(-1000))
    expect(winChanceFromCp(1000)).toBeCloseTo(0.9754, 3)
    expect(winChanceFromCp(1000)).toBeLessThan(1)
  })
})

describe('winChance', () => {
  it('gives each colour its own share of a centipawn evaluation', () => {
    expect(winChance({ cp: 100 }, 'w', 'w')).toBeCloseTo(0.591, 3)
    expect(winChance({ cp: 100 }, 'b', 'w')).toBeCloseTo(0.409, 3)
    expect(winChance({ cp: -300 }, 'b', 'b')).toBeCloseTo(0.7512, 3)
  })

  it('does not depend on the side to move for centipawns', () => {
    expect(winChance({ cp: 80 }, 'w', 'b')).toBe(winChance({ cp: 80 }, 'w', 'w'))
  })

  it('is 1 for the side with a forced mate and 0 for the other', () => {
    expect(winChance({ mate: 3 }, 'w', 'w')).toBe(1)
    expect(winChance({ mate: 3 }, 'b', 'w')).toBe(0)
    expect(winChance({ mate: -1 }, 'b', 'b')).toBe(1)
    expect(winChance({ mate: -1 }, 'w', 'b')).toBe(0)
  })

  it('reads mate 0 as a loss for the side to move', () => {
    // Black to move and checkmated: White has won.
    expect(winChance({ mate: 0 }, 'w', 'b')).toBe(1)
    expect(winChance({ mate: 0 }, 'b', 'b')).toBe(0)
    // White to move and checkmated: Black has won.
    expect(winChance({ mate: 0 }, 'w', 'w')).toBe(0)
    expect(winChance({ mate: 0 }, 'b', 'w')).toBe(1)
  })

  it('prefers the mate when an evaluation has both fields', () => {
    expect(winChance({ cp: 250, mate: -4 }, 'w', 'w')).toBe(0)
  })

  it('is even for a finished game without a winner', () => {
    expect(winChance({}, 'w', 'b')).toBe(0.5)
    expect(winChance({}, 'b', 'b')).toBe(0.5)
  })
})

describe('forcedMateFor', () => {
  it('names the side that mates', () => {
    expect(forcedMateFor({ mate: 2 }, 'b')).toBe('w')
    expect(forcedMateFor({ mate: -7 }, 'b')).toBe('b')
  })

  it('names the side that delivered a checkmate already on the board', () => {
    expect(forcedMateFor({ mate: 0 }, 'b')).toBe('w')
    expect(forcedMateFor({ mate: 0 }, 'w')).toBe('b')
  })

  it('is null without a mate', () => {
    expect(forcedMateFor({ cp: 2000 }, 'w')).toBeNull()
    expect(forcedMateFor({}, 'w')).toBeNull()
  })
})
