// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  afterPass,
  attackers,
  defenders,
  exchangeGain,
  matesInOne,
  pinLine,
  seeMove,
  winningCaptures,
} from './board'
import { legalPosition } from './testHelpers'

const see = (fen: string, from: string, to: string) =>
  seeMove(legalPosition(fen), { from, to } as Parameters<typeof seeMove>[1])

describe('seeMove', () => {
  it('counts an undefended piece as won in full', () => {
    expect(see('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1', 'd1', 'd5')).toBe(3)
  })

  it('is negative when a defended piece is taken by a more valuable one', () => {
    // Rxd5 exd5 gives a rook for a knight.
    expect(see('4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1', 'd1', 'd5')).toBe(-2)
    // Qxd5 exd5 gives a queen for a pawn.
    expect(see('4k3/8/4p3/3p4/8/8/8/3QK3 w - - 0 1', 'd1', 'd5')).toBe(-8)
  })

  it('is zero for an even trade', () => {
    expect(see('4k3/8/4p3/3n4/8/8/6B1/4K3 w - - 0 1', 'g2', 'd5')).toBe(0)
  })

  it('lets a piece standing behind the capturing piece join the exchange', () => {
    // Rxd5 Rxd5 Rxd5: the rook on d1 recaptures through the vacated d2.
    expect(see('3rk3/8/8/3p4/8/8/3R4/3RK3 w - - 0 1', 'd2', 'd5')).toBe(1)
    // Without the second rook the same capture loses a rook for a pawn.
    expect(see('3rk3/8/8/3p4/8/8/3R4/4K3 w - - 0 1', 'd2', 'd5')).toBe(-4)
  })

  it('stops the exchange when continuing would lose material', () => {
    // Rxd5 exd5 Rxd5 Rxd5 would cost White two rooks. After Rxd5 exd5 White
    // stops, so the capture costs a rook for a knight.
    expect(see('3rk3/8/4p3/3n4/8/8/3R4/3RK3 w - - 0 1', 'd2', 'd5')).toBe(-2)
  })

  it('does not let a king recapture on a protected square', () => {
    // The king is the only defender of d5, and after Rxd5 the bishop covers d5.
    expect(see('8/8/4k3/3n4/8/8/6B1/3RK3 w - - 0 1', 'd1', 'd5')).toBe(3)
    // Without the bishop the king recaptures.
    expect(see('8/8/4k3/3n4/8/8/8/3RK3 w - - 0 1', 'd1', 'd5')).toBe(-2)
  })

  it('does not let an absolutely pinned piece recapture', () => {
    // The e6 pawn is pinned to its king by the rook on e1.
    expect(see('4k3/8/4p3/3n4/8/8/8/3RR1K1 w - - 0 1', 'd1', 'd5')).toBe(3)
  })

  it('scores a quiet move by the safety of the destination square', () => {
    // d4 is covered by the c5 pawn.
    expect(see('4k3/8/8/2p5/8/5N2/8/4K3 w - - 0 1', 'f3', 'd4')).toBe(-3)
    expect(see('4k3/8/8/2p5/8/5N2/8/4K3 w - - 0 1', 'f3', 'e5')).toBe(0)
  })

  it('counts a promotion and leaves the position unchanged', () => {
    const chess = legalPosition('3r2k1/4P3/8/8/8/8/8/4K3 w - - 0 1')
    const fen = chess.fen()
    // exd8=Q+ wins a rook and turns a pawn into a queen.
    expect(seeMove(chess, { from: 'e7', to: 'd8', promotion: 'q' })).toBe(13)
    expect(chess.fen()).toBe(fen)
  })

  it('counts a promotion made by a recapturing pawn', () => {
    // Nd1 exd1=Q+ Kxd1 costs White a knight for a pawn.
    expect(see('4k3/8/8/8/8/4N3/4p3/2K5 w - - 0 1', 'e3', 'd1')).toBe(-2)
  })

  it('throws on an illegal move', () => {
    expect(() => see('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1', 'd1', 'e5')).toThrow()
  })
})

describe('exchangeGain', () => {
  it('is what the side to move wins by capturing on the square', () => {
    expect(exchangeGain(legalPosition('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1'), 'd5')).toBe(3)
  })

  it('is zero when capturing does not pay, an own piece is there, or the square is empty', () => {
    const chess = legalPosition('4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1')
    expect(exchangeGain(chess, 'd5')).toBe(0)
    expect(exchangeGain(chess, 'd1')).toBe(0)
    expect(exchangeGain(chess, 'a4')).toBe(0)
  })

  it('uses the least valuable attacker first', () => {
    // Pawn takes the defended knight (wins 3 for 1), not the queen (would lose 6).
    expect(exchangeGain(legalPosition('4k3/8/4p3/3n4/4P3/8/8/3QK3 w - - 0 1'), 'd5')).toBe(3)
    // The same with the queen on d8, where chess.js lists it before the pawn.
    expect(exchangeGain(legalPosition('3Q4/7k/4p3/3n4/4P3/8/8/4K3 w - - 0 1'), 'd5')).toBe(3)
  })
})

describe('defenders and pins', () => {
  it('lists the pieces that protect a piece', () => {
    const chess = legalPosition('4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1')
    expect(defenders(chess, 'd5')).toEqual(['e6'])
    expect(attackers(chess, 'd5', 'w')).toEqual(['d1'])
    expect(defenders(chess, 'd1')).toEqual(['e1'])
  })

  it('leaves out a defender that is pinned to its king', () => {
    const chess = legalPosition('4k3/8/4p3/3n4/8/8/8/3RR1K1 w - - 0 1')
    expect(attackers(chess, 'd5', 'b')).toEqual(['e6'])
    expect(defenders(chess, 'd5')).toEqual([])
    expect(pinLine(chess, 'e6')).toEqual([0, -1])
    expect(pinLine(chess, 'd5')).toBeUndefined()
  })

  it('sees a pin along a diagonal and ignores a piece that cannot pin on that line', () => {
    // The bishop on a4 pins the knight on d7. A rook on the same diagonal would not.
    expect(pinLine(legalPosition('4k3/3n4/8/8/B7/8/8/4K3 w - - 0 1'), 'd7')).toEqual([-1, -1])
    expect(pinLine(legalPosition('4k3/3n4/8/8/R7/8/8/4K3 w - - 0 1'), 'd7')).toBeUndefined()
  })

  it('does not call a piece pinned when a second piece stands on the line', () => {
    const chess = legalPosition('4k3/4r3/8/4p3/8/8/8/4R1K1 w - - 0 1')
    expect(pinLine(chess, 'e7')).toBeUndefined()
    expect(pinLine(chess, 'e5')).toBeUndefined()
    expect(defenders(chess, 'e5')).toEqual(['e7'])
  })
})

describe('winningCaptures', () => {
  it('lists captures that win material and no others', () => {
    // The a5 knight is free, the d5 knight is defended by a pawn, the h5 pawn is free.
    const chess = legalPosition('4k3/8/4p3/n2n3p/8/8/8/R2RK2R w - - 0 1')
    const found = winningCaptures(chess)
      .map((threat) => `${threat.piece}${threat.square}:${threat.gain}`)
      .sort()
    expect(found).toEqual(['na5:3', 'ph5:1'])
  })

  it('reports the square of the pawn taken en passant', () => {
    const chess = legalPosition('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2')
    expect(winningCaptures(chess).map((threat) => threat.square)).toEqual(['d5'])
  })
})

describe('matesInOne', () => {
  it('finds a back rank mate', () => {
    const chess = legalPosition('4r1k1/8/8/8/8/8/5PPP/6K1 b - - 0 1')
    expect(matesInOne(chess).map((move) => move.san)).toEqual(['Re1#'])
  })

  it('finds nothing when the king has an escape square', () => {
    expect(matesInOne(legalPosition('4r1k1/8/8/8/8/7P/5PP1/6K1 b - - 0 1'))).toEqual([])
  })
})

describe('afterPass', () => {
  it('gives the move to the other side and clears the en passant square', () => {
    const passed = afterPass('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2')
    expect(passed?.fen()).toBe('4k3/8/8/3pP3/8/8/8/4K3 b - - 0 2')
  })

  it('is undefined when the side to move is in check', () => {
    expect(afterPass('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1')).toBeUndefined()
  })
})
