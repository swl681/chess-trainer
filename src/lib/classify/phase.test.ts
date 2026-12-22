// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { gamePhase } from './phase'

/** FEN after playing a line of SAN moves from the starting position. */
function fenAfter(moves: string): string {
  const chess = new Chess()
  for (const san of moves.split(' ')) chess.move(san)
  return chess.fen()
}

describe('gamePhase with a Lichess division', () => {
  const division = { middle: 22, end: 61 }

  it('splits the game at the given plies', () => {
    expect(gamePhase(0, division)).toBe('opening')
    expect(gamePhase(21, division)).toBe('opening')
    expect(gamePhase(22, division)).toBe('middlegame')
    expect(gamePhase(60, division)).toBe('middlegame')
    expect(gamePhase(61, division)).toBe('endgame')
    expect(gamePhase(90, division)).toBe('endgame')
  })

  it('treats a missing value as a phase that was never reached', () => {
    expect(gamePhase(80, { middle: 22 })).toBe('middlegame')
    expect(gamePhase(80, {})).toBe('opening')
    expect(gamePhase(30, { end: 30 })).toBe('endgame')
  })

  it('treats null like a missing value', () => {
    expect(gamePhase(5, { middle: null, end: null })).toBe('opening')
    expect(gamePhase(30, { middle: 22, end: null })).toBe('middlegame')
  })

  it('takes the division over the position', () => {
    const bareKings = '8/8/4k3/8/8/4K3/8/8 w - - 0 40'
    expect(gamePhase(10, division, bareKings)).toBe('opening')
  })
})

describe('gamePhase from the position', () => {
  it('is the opening at the start and while pieces are still at home', () => {
    expect(gamePhase(0, undefined, new Chess().fen())).toBe('opening')
    expect(gamePhase(6, undefined, fenAfter('e4 e5 Nf3 Nc6 Bc4 Bc5'))).toBe('opening')
  })

  it('is the middlegame once one side has fewer than four pieces on its home rank', () => {
    const developed = fenAfter('e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3 d6 Nc3 O-O Bg5 Be6 Qd2')
    // White has only the two rooks and the king left on the first rank.
    expect(gamePhase(15, undefined, developed)).toBe('middlegame')
    // One move earlier the queen was still at home.
    const earlier = fenAfter('e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3 d6 Nc3 O-O Bg5 Be6')
    expect(gamePhase(14, undefined, earlier)).toBe('opening')
  })

  it('looks at the home rank of both sides', () => {
    // Black has castled and developed everything, White has not moved a piece.
    const fen = 'r4rk1/pppqbppp/2npbn2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQ - 0 9'
    expect(gamePhase(16, undefined, fen)).toBe('middlegame')
  })

  it('is still the opening with eleven pieces that are at home', () => {
    const fen = 'rnbq1rk1/ppp2ppp/2n5/8/8/2N5/PPP2PPP/R1BQ1RK1 w - - 0 12'
    expect(gamePhase(22, undefined, fen)).toBe('opening')
  })

  it('throws on a malformed position', () => {
    expect(() => gamePhase(3, undefined, 'not a fen')).toThrow()
  })

  it('is the middlegame with ten or fewer pieces even when they are at home', () => {
    // Five pieces each, four of them and the king on the home rank.
    const fen = 'r1bq1rk1/ppp2ppp/2n5/8/8/2N5/PPP2PPP/R1BQ1RK1 w - - 0 12'
    expect(gamePhase(22, undefined, fen)).toBe('middlegame')
  })

  it('is the endgame with six or fewer pieces, and not with seven', () => {
    expect(gamePhase(70, undefined, '8/5pk1/6p1/8/8/1R6/r4PPP/6K1 w - - 0 36')).toBe('endgame')
    expect(gamePhase(50, undefined, '2r2rk1/5ppp/2n5/8/8/2N5/5PPP/2R2RK1 w - - 0 26')).toBe('endgame')
    expect(gamePhase(50, undefined, '2r2rk1/4bppp/2n5/8/8/2N5/5PPP/2R2RK1 w - - 0 26')).toBe('middlegame')
  })

  it('ignores the ply when a position is given', () => {
    expect(gamePhase(2, undefined, '8/5pk1/6p1/8/8/1R6/r4PPP/6K1 w - - 0 36')).toBe('endgame')
    expect(gamePhase(90, undefined, new Chess().fen())).toBe('opening')
  })
})

describe('gamePhase from the ply alone', () => {
  it('guesses from the move number', () => {
    expect(gamePhase(0)).toBe('opening')
    expect(gamePhase(19)).toBe('opening')
    expect(gamePhase(20)).toBe('middlegame')
    expect(gamePhase(59)).toBe('middlegame')
    expect(gamePhase(60)).toBe('endgame')
  })
})
