// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { numberedMove, sanFromUci } from './moveText'

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const CAN_CASTLE = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'

describe('numberedMove', () => {
  it('writes the move number for White and for Black', () => {
    expect(numberedMove(0, 'e4')).toBe('1. e4')
    expect(numberedMove(1, 'e5')).toBe('1... e5')
    expect(numberedMove(26, 'Qxd5')).toBe('14. Qxd5')
    expect(numberedMove(27, 'Qxd5')).toBe('14... Qxd5')
  })
})

describe('sanFromUci', () => {
  it('converts a move to standard notation', () => {
    expect(sanFromUci(START, 'g1f3')).toBe('Nf3')
  })

  it('converts a promotion', () => {
    expect(sanFromUci('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8q')).toBe('a8=Q')
  })

  it('reads castling in both notations', () => {
    expect(sanFromUci(CAN_CASTLE, 'e1g1')).toBe('O-O')
    expect(sanFromUci(CAN_CASTLE, 'e1h1')).toBe('O-O')
  })

  it('returns the text unchanged for a move that is not legal', () => {
    expect(sanFromUci(START, 'e2e5')).toBe('e2e5')
    expect(sanFromUci(START, 'nonsense')).toBe('nonsense')
  })
})
