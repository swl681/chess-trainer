// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { BEFORE_BLUNDER_FEN, BEFORE_MATE_FEN } from '../__fixtures__/engine'
import { classifyMistake } from '../classify'
import { mistakeDetails } from './mistakeDetails'
import type { FlaggedMove } from './types'

/** Black's 3... Nf6 in Scholar's Mate, which allows mate on f7. */
function nf6(overrides: Partial<FlaggedMove> = {}): FlaggedMove {
  return {
    ply: 5,
    color: 'b',
    san: 'Nf6',
    uci: 'g8f6',
    fenBefore: BEFORE_BLUNDER_FEN,
    fenAfter: BEFORE_MATE_FEN,
    evalBefore: { cp: 10, best: 'g7g6' },
    evalAfter: { mate: 1 },
    bestMove: 'g7g6',
    winChanceLoss: 0.5,
    severity: 'blunder',
    missedMate: false,
    allowedMate: true,
    ...overrides,
  }
}

/** A bare kings and pawns position, an endgame by material. */
const PAWN_ENDING = '8/5k2/8/8/4P3/8/5K2/8 w - - 0 60'

describe('mistakeDetails', () => {
  it('labels the move with the classifier', () => {
    expect(mistakeDetails({}, nf6(), classifyMistake).labels).toEqual(['allowed-mate', 'missed-threat'])
    expect(mistakeDetails({}, nf6(), () => ['hung-piece']).labels).toEqual(['hung-piece'])
  })

  it('gives no labels without a classifier or when the classifier throws', () => {
    const broken = () => {
      throw new Error('classifier bug')
    }
    expect(mistakeDetails({}, nf6())).toEqual({ labels: [], phase: 'opening' })
    expect(mistakeDetails({}, nf6(), broken)).toEqual({ labels: [], phase: 'opening' })
  })

  it('takes the phase from the Lichess division when the game has one', () => {
    expect(mistakeDetails({ division: { middle: 4, end: 30 } }, nf6()).phase).toBe('middlegame')
    expect(mistakeDetails({ division: { middle: 4, end: 5 } }, nf6()).phase).toBe('endgame')
    expect(mistakeDetails({ division: { middle: 12 } }, nf6()).phase).toBe('opening')
    expect(mistakeDetails({ division: {} }, nf6({ fenBefore: PAWN_ENDING })).phase).toBe('opening')
  })

  it('takes the phase from the position otherwise', () => {
    expect(mistakeDetails({}, nf6()).phase).toBe('opening')
    expect(mistakeDetails({}, nf6({ fenBefore: PAWN_ENDING })).phase).toBe('endgame')
  })

  it('falls back to the move number when the position cannot be read', () => {
    expect(mistakeDetails({}, nf6({ fenBefore: 'not a position' })).phase).toBe('opening')
    expect(mistakeDetails({}, nf6({ fenBefore: 'not a position', ply: 70 })).phase).toBe('endgame')
  })

  it('gives the clock of the move in seconds when the game has clocks', () => {
    const clocks = [60000, 60000, 59800, 59900, 59000, 58750, 58000]
    expect(mistakeDetails({ clocks }, nf6()).clockSeconds).toBe(587.5)
    expect(mistakeDetails({ clocks }, nf6({ ply: 0 })).clockSeconds).toBe(600)
  })

  it('leaves the clock out when the game has none for the move', () => {
    expect(mistakeDetails({}, nf6())).not.toHaveProperty('clockSeconds')
    expect(mistakeDetails({ clocks: [] }, nf6())).not.toHaveProperty('clockSeconds')
    expect(mistakeDetails({ clocks: [60000, 60000] }, nf6())).not.toHaveProperty('clockSeconds')
  })
})
