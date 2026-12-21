import { describe, expect, it } from 'vitest'
import { movesFromPgn } from './position'

describe('movesFromPgn', () => {
  it('returns each move with the position before and after it', () => {
    const moves = movesFromPgn('1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0')

    expect(moves).toHaveLength(7)
    expect(moves[0]).toMatchObject({ ply: 0, san: 'e4', uci: 'e2e4', color: 'w' })
    expect(moves[0].fenBefore).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
    expect(moves[1].fenBefore).toBe(moves[0].fenAfter)
    expect(moves[6]).toMatchObject({ san: 'Qxf7#', uci: 'h5f7', color: 'w' })
  })

  it('includes the promotion piece in UCI notation', () => {
    const pgn = '[SetUp "1"]\n[FEN "8/P6k/8/8/8/8/7K/8 w - - 0 1"]\n\n1. a8=Q 1-0'
    expect(movesFromPgn(pgn)[0].uci).toBe('a7a8q')
  })

  it('throws on a PGN with an illegal move', () => {
    expect(() => movesFromPgn('1. e4 e5 2. Ke3')).toThrow()
  })
})
