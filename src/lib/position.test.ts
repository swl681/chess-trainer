import { describe, expect, it } from 'vitest'
import { movesFromPgn, movesFromSan } from './position'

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

describe('movesFromSan', () => {
  it('replays a space-separated move list from the start position', () => {
    const moves = movesFromSan('e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#')

    expect(moves).toHaveLength(7)
    expect(moves[0]).toEqual({
      ply: 0,
      fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      san: 'e4',
      uci: 'e2e4',
      color: 'w',
    })
    expect(moves[5]).toMatchObject({ ply: 5, san: 'Nf6', uci: 'g8f6', color: 'b' })
    expect(moves[6]).toMatchObject({ ply: 6, san: 'Qxf7#', uci: 'h5f7', color: 'w' })
    expect(moves[6].fenAfter).toBe('r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4')
  })

  it('chains positions: each move starts where the previous one ended', () => {
    const moves = movesFromSan('d4 d5 c4 dxc4 e3 b5')
    for (let ply = 1; ply < moves.length; ply++) {
      expect(moves[ply].fenBefore).toBe(moves[ply - 1].fenAfter)
    }
  })

  it('gives the same result as movesFromPgn for the same game', () => {
    expect(movesFromSan('e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6')).toEqual(
      movesFromPgn('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6'),
    )
  })

  it('writes castling and promotion in UCI notation', () => {
    const castle = movesFromSan('e4 e5 Nf3 Nc6 Bc4 Bc5 O-O')
    expect(castle[6]).toMatchObject({ san: 'O-O', uci: 'e1g1' })

    const promotion = movesFromSan('a4 b5 axb5 a6 bxa6 Bb7 axb7 Nc6 bxa8=Q')
    expect(promotion[8]).toMatchObject({ san: 'bxa8=Q', uci: 'b7a8q' })
  })

  it('returns no moves for an empty string and ignores extra spaces', () => {
    expect(movesFromSan('')).toEqual([])
    expect(movesFromSan('  e4   e5 ')).toHaveLength(2)
  })

  it('throws on an illegal move and names it', () => {
    expect(() => movesFromSan('e4 e5 Ke3')).toThrow('Illegal move "Ke3" at ply 2')
  })

  it('throws on text that is not a move', () => {
    expect(() => movesFromSan('e4 hello')).toThrow('Illegal move "hello" at ply 1')
  })
})
