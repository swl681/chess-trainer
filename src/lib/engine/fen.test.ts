// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { assertSearchablePosition } from './fen'

describe('assertSearchablePosition', () => {
  it('accepts normal positions', () => {
    const fens = [
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      // The side to move is in check, which is legal.
      '7k/8/8/8/8/8/7r/5K1q w - - 0 1',
      // Checkmate and stalemate.
      '6k1/8/8/8/8/8/5PPP/r5K1 w - - 0 1',
      '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
    ]
    for (const fen of fens) expect(() => assertSearchablePosition(fen)).not.toThrow()
  })

  it('rejects a position where the side not to move is in check', () => {
    expect(() => assertSearchablePosition('7k/8/8/8/8/5q2/7r/5K2 b - - 0 1')).toThrow(
      'side not to move is in check',
    )
    expect(() => assertSearchablePosition('4k3/8/8/8/8/8/8/4RK2 w - - 0 1')).toThrow(
      'side not to move is in check',
    )
  })

  it('rejects kings that stand next to each other', () => {
    expect(() => assertSearchablePosition('kK6/8/8/8/8/8/8/8 w - - 0 1')).toThrow('Illegal position')
  })

  it('rejects malformed FENs and missing kings', () => {
    expect(() => assertSearchablePosition('not a fen')).toThrow('Invalid FEN')
    expect(() => assertSearchablePosition('')).toThrow('Invalid FEN')
    expect(() => assertSearchablePosition('7k/8/8/8/8/8/8/8 w - - 0 1')).toThrow('Invalid FEN')
    expect(() => assertSearchablePosition('8/8/8/8/8/8/8/8 w - - 0 1')).toThrow('Invalid FEN')
    expect(() => assertSearchablePosition('P6k/8/8/8/8/8/8/K7 w - - 0 1')).toThrow('Invalid FEN')
  })
})
