// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { classifyMistake } from './classify'
import { flag, legalPosition } from './testHelpers'

/** Labels for a position (pieces only, White to move) with a played and a best move. */
const white = (board: string, played: string, best?: string) =>
  classifyMistake(flag(`${board} w - - 0 1`, played, best))
/** The same with Black to move. */
const black = (board: string, played: string, best?: string) =>
  classifyMistake(flag(`${board} b - - 0 1`, played, best))

describe('test helper', () => {
  it('rejects a position where the side not to move is in check', () => {
    expect(() => legalPosition('4k3/8/8/8/8/8/8/4RK2 w - - 0 1')).toThrow(/in check/)
  })

  it('rejects illegal moves and malformed positions', () => {
    expect(() => flag('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1', 'Rd9')).toThrow()
    expect(() => flag('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1', 'Kf2', 'd1e5')).toThrow()
    expect(() => flag('8/8/8/3n4/8/8/8/3RK3 w - - 0 1', 'Kf2')).toThrow()
  })

  it('fills in the move and both positions', () => {
    const flagged = flag('4k3/8/8/3n4/8/8/8/3RK3 b - - 0 12', 'Nf4', 'Kd7')
    expect(flagged).toMatchObject({
      ply: 23,
      color: 'b',
      san: 'Nf4',
      uci: 'd5f4',
      bestMove: 'e8d7',
      fenAfter: '4k3/8/8/8/5n2/8/8/3RK3 w - - 1 13',
    })
  })
})

describe('allowed-mate and missed-mate', () => {
  // White can play Ra8#.
  const mateBoard = '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1'
  // After Rd7 Black has Re1#, which the rook on d1 prevented.
  const backRank = '4r1k1/8/8/8/8/8/5PPP/3R2K1 w - - 0 1'

  it('labels a missed mate when the flag is set', () => {
    expect(classifyMistake(flag(mateBoard, 'Kf2', 'Ra8#', { missedMate: true }))).toEqual(['missed-mate'])
    const scholar = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 4 4'
    expect(classifyMistake(flag(scholar, 'd3', 'Qxf7#', { missedMate: true }))).toEqual(['missed-mate'])
  })

  it('labels an allowed mate when the flag is set', () => {
    expect(classifyMistake(flag(backRank, 'Rd7', 'h3', { allowedMate: true }))).toEqual(['allowed-mate'])
    expect(classifyMistake(flag(mateBoard, 'Kf2', undefined, { allowedMate: true, missedMate: true }))).toEqual([
      'allowed-mate',
      'missed-mate',
    ])
  })

  it('does not label a mate from the position alone', () => {
    // The mate is on the board in both cases, but the flags say it was not the issue.
    expect(classifyMistake(flag(mateBoard, 'Kf2', 'Ra8#'))).toEqual([])
    expect(classifyMistake(flag(backRank, 'Rd7', 'h3'))).toEqual([])
  })
})

describe('hung-piece', () => {
  it('matches a piece moved to a square where a pawn takes it', () => {
    expect(white('4k3/8/8/2p5/8/5N2/8/4K3', 'Nd4', 'Ne5')).toEqual(['hung-piece'])
    expect(black('4k3/8/5n2/8/2P5/8/8/4K3', 'Nd5', 'Ne4')).toEqual(['hung-piece'])
  })

  it('matches a loss of exactly two pawns of material', () => {
    // Nd4 cxd4 cxd4 gives a knight for a pawn.
    expect(white('4k3/8/8/2p5/8/2P2N2/8/4K3', 'Nd4', 'Ne5')).toEqual(['hung-piece'])
    // Rxd5 exd5 gives a rook for a knight.
    expect(white('4k3/8/4p3/3n4/8/8/8/3RK3', 'Rxd5', 'Kf2')).toEqual(['hung-piece'])
  })

  it('matches a queen that takes a protected pawn', () => {
    expect(white('4k3/8/4p3/3p4/8/8/8/3QK3', 'Qxd5', 'Kf2')).toEqual(['hung-piece'])
  })

  it('matches a piece left without its only defender', () => {
    // The queen protected the bishop against the rook on c8.
    expect(white('2r1k3/8/8/8/2B5/1Q6/8/4K3', 'Qa3', 'Bd5')).toEqual(['hung-piece'])
    // The king protected the rook on d1.
    expect(white('3rk3/8/8/8/8/8/8/3RK3', 'Kf2', 'Rxd8+')).toEqual(['hung-piece'])
    // Black: the queen protected the bishop against the rook on c1.
    expect(black('4k3/8/1q6/2b5/8/8/8/2R1K3', 'Qa6', 'Bd4')).toEqual(['hung-piece'])
  })

  it('matches a piece left behind by queenside castling written as king takes rook', () => {
    const whiteCastle = flag('4kr2/8/8/8/8/8/5N2/R3K3 w Q - 0 1', 'O-O-O', 'Nd3', { uci: 'e1a1' })
    expect(classifyMistake(whiteCastle)).toEqual(['hung-piece'])
    const blackCastle = flag('r3k3/5n2/8/8/8/8/8/4KR2 b q - 0 1', 'O-O-O', 'Nd6', { uci: 'e8a8' })
    expect(classifyMistake(blackCastle)).toEqual(['hung-piece'])
  })

  it('does not match a promoted pawn that is taken at once', () => {
    // e8=Q+ Rxe8+ costs the pawn only. Taking the rook was the move.
    expect(white('3r2k1/4P3/8/8/8/8/8/4K3', 'e8=Q+', 'exd8=Q+')).toEqual(['missed-capture'])
  })

  it('does not look for a newly undefended piece when the mover was in check', () => {
    // Kf2 abandons the knight on d2, but with the king in check there is no
    // "before" to compare with. Known gap.
    expect(white('3rr1k1/8/8/8/8/8/3N4/4K3', 'Kf2', 'Kd1')).toEqual([])
  })

  it('matches a piece left behind by castling, with castling written as king takes rook', () => {
    const flagged = flag('3rk3/8/8/8/8/8/3N4/4K2R w K - 0 1', 'O-O', 'Nf3', { uci: 'e1h1' })
    expect(classifyMistake(flagged)).toEqual(['hung-piece'])
  })

  it('does not match a piece moved to an attacked square that is defended well enough', () => {
    // Bxd4 cxd4 is an even trade.
    expect(white('4k3/6b1/8/8/8/2P2N2/8/4K3', 'Nd4', 'Ne5')).toEqual([])
  })

  it('does not match an even trade', () => {
    expect(white('4k3/8/4p3/3n4/8/8/6B1/4K3', 'Bxd5', 'Kf2')).toEqual([])
  })

  it('does not match a lost pawn', () => {
    expect(white('4k3/8/8/3p4/8/8/4P3/4K3', 'e4', 'e3')).toEqual([])
  })

  it('does not match a piece that was already hanging and stayed where it was', () => {
    expect(white('r3k3/8/8/N7/8/8/8/4K3', 'Kd2', 'Nb3')).not.toContain('hung-piece')
  })

  it('does not match when the defender moves but still defends', () => {
    expect(white('3rk3/8/8/8/8/8/8/3RK3', 'Ke2', 'Rxd8+')).toEqual([])
  })
})

describe('missed-capture', () => {
  it('matches a free piece that was not taken', () => {
    expect(white('4k3/8/8/3n4/8/8/8/3RK3', 'Kf2', 'Rxd5')).toEqual(['missed-capture'])
    expect(black('3rk3/8/8/8/3N4/8/8/4K3', 'Kf7', 'Rxd4')).toEqual(['missed-capture'])
  })

  it('matches a protected piece that a pawn could have taken', () => {
    expect(white('4k3/8/4p3/3b4/4P3/8/8/4K3', 'Kd2', 'exd5')).toEqual(['missed-capture'])
  })

  it('matches when the wrong, losing capture was played instead', () => {
    // Rxd5 wins a knight. Rxh5 takes a pawn and loses the rook to the g6 pawn.
    expect(white('4k3/8/6p1/3n3p/8/8/8/3RK2R', 'Rxh5', 'Rxd5')).toEqual(['hung-piece', 'missed-capture'])
  })

  it('matches a missed capture that promotes', () => {
    expect(white('3r2k1/4P3/8/8/8/8/8/4K3', 'Kf2', 'exd8=Q+')).toEqual(['missed-capture'])
  })

  it('does not match a missed en passant capture, which wins only a pawn', () => {
    expect(classifyMistake(flag('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2', 'Kd2', 'exd6'))).toEqual([])
  })

  it('does not match a best move that is an even trade', () => {
    expect(white('3rk3/8/8/8/8/8/8/3RK3', 'Ke2', 'Rxd8+')).not.toContain('missed-capture')
  })

  it('does not match a best move that only wins a pawn', () => {
    expect(white('4k3/8/8/3p4/8/8/8/3RK3', 'Kf2', 'Rxd5')).toEqual([])
  })

  it('does not match a best move that is a capture losing material by exchange', () => {
    expect(white('4k3/8/4p3/3p4/8/8/8/3QK3', 'Kf2', 'Qxd5')).toEqual([])
  })

  it('does not match when another capture of the same piece was played', () => {
    expect(white('4k3/8/8/3n3R/8/8/8/3RK3', 'Rhxd5', 'Rdxd5')).toEqual([])
  })

  it('does not match without a usable best move', () => {
    const board = '4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1'
    expect(classifyMistake(flag(board, 'Kf2'))).toEqual([])
    expect(classifyMistake(flag(board, 'Kf2', undefined, { bestMove: 'd1e5' }))).toEqual([])
    expect(classifyMistake(flag(board, 'Kf2', undefined, { bestMove: 'nonsense' }))).toEqual([])
    expect(classifyMistake(flag(board, 'Rxd5', 'Rxd5'))).toEqual([])
  })
})

describe('missed-threat', () => {
  it('matches an attacked, undefended piece that was left where it was', () => {
    expect(white('r3k3/8/8/N7/8/8/8/4K3', 'Kd2', 'Nb3')).toEqual(['missed-threat'])
    expect(black('4k3/8/8/8/n7/8/8/R3K3', 'Kd7', 'Nb6')).toEqual(['missed-threat'])
  })

  it('matches a piece attacked by a pawn, where being defended does not help', () => {
    expect(white('4k3/8/8/3p4/4B3/3P4/8/4K3', 'Kd2', 'Bf3')).toEqual(['missed-threat'])
  })

  it('matches a mate in one that was already threatened and not stopped', () => {
    expect(white('4r1k1/8/8/8/8/8/P4PPP/6K1', 'a3', 'h3')).toEqual(['missed-threat'])
    // 3...Nf6 walks into Qxf7#, 3...g6 stops it.
    const scholar = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3'
    expect(classifyMistake(flag(scholar, 'Nf6', 'g6', { allowedMate: true }))).toEqual([
      'allowed-mate',
      'missed-threat',
    ])
  })

  it('matches when the best move is a check by the threatened piece', () => {
    expect(white('r2k4/8/8/N7/8/8/8/4K3', 'Kd2', 'Nb7+')).toEqual(['missed-threat'])
  })

  it('does not match when the best move is a check that leaves the piece hanging', () => {
    // After the check the knight cannot be taken at once, but it still hangs.
    expect(white('r3k3/8/8/N7/8/8/4B3/4K3', 'Kd2', 'Bb5+')).toEqual([])
    expect(black('4k3/4b3/8/8/n7/8/8/R3K3', 'Kd7', 'Bb4+')).toEqual([])
  })

  it('does not match an attacked piece that is defended well enough', () => {
    expect(white('4k3/6b1/8/8/3N4/2P5/8/4K3', 'Kd2', 'Kf2')).toEqual([])
  })

  it('does not match when the best move leaves the piece hanging as well', () => {
    // The knight on a5 hangs, but the best move is to win the queen instead.
    expect(white('r3k3/3q4/8/N7/8/8/8/3RK3', 'Ke2', 'Rxd7')).toEqual(['missed-capture'])
  })

  it('does not match a threatened piece that moved to another losable square', () => {
    expect(white('r3k3/8/8/N7/p7/8/8/4K3', 'Nb3', 'Nc4')).toEqual(['hung-piece'])
  })

  it('does not match a threat that the played move created', () => {
    expect(white('2r1k3/8/8/8/2B5/1Q6/8/4K3', 'Qa3', 'Bd5')).not.toContain('missed-threat')
    // The mate on e1 only exists once the rook has left the back rank.
    expect(white('4r1k1/8/8/8/8/8/5PPP/3R2K1', 'Rd7', 'h3')).not.toContain('missed-threat')
  })

  it('does not match without a best move', () => {
    expect(white('r3k3/8/8/N7/8/8/8/4K3', 'Kd2')).toEqual([])
  })
})

describe('missed-fork', () => {
  it('matches a knight fork of king and rook', () => {
    expect(white('r3k3/8/8/3N4/8/8/8/4K3', 'Kd2', 'Nc7+')).toEqual(['missed-fork'])
    expect(black('4k3/8/8/8/3n4/8/8/R3K3', 'Kd7', 'Nc2+')).toEqual(['missed-fork'])
  })

  it('matches a protected pawn forking two pieces', () => {
    expect(white('4k3/8/3n1b2/8/3PP3/8/8/4K3', 'Kd2', 'e5')).toEqual(['missed-fork'])
  })

  it('matches a queen check that also attacks an undefended piece', () => {
    expect(white('4k3/8/8/8/8/8/n7/3QK3', 'Kf2', 'Qa4+')).toEqual(['missed-fork'])
  })

  it('does not match a capture that is simply recaptured', () => {
    // Queen trades: the capturing queen checks and attacks pieces, then is taken.
    const queens = 'rnbqkbnr/ppp2ppp/8/4p3/4P3/8/PPP2PPP/RNBQKBNR'
    expect(classifyMistake(flag(`${queens} w KQkq - 0 4`, 'Nf3', 'Qxd8+'))).toEqual([])
    expect(classifyMistake(flag(`${queens} b KQkq - 0 4`, 'Nf6', 'Qxd1+'))).toEqual([])
    // exd5 attacks knight and bishop, but the pawn is just taken back.
    const pawns = 'r2qkbnr/ppp2ppp/2n1b3/3pp3/4P3/3P1N2/PPP2PPP/RNBQKB1R w KQkq - 0 5'
    expect(classifyMistake(flag(pawns, 'a3', 'exd5'))).toEqual([])
  })

  it('does not match a best move that is checkmate', () => {
    // Qe8# also attacks the loose knight on a4, but mate is the point.
    const flagged = flag('6k1/5ppp/8/8/n7/8/8/4Q1K1 w - - 0 1', 'Kf2', 'Qe8#', { missedMate: true })
    expect(classifyMistake(flagged)).toEqual(['missed-mate'])
  })

  it('does not match a knight attacking two defended pawns', () => {
    expect(white('4k3/1p3p2/2p1p3/8/8/5N2/8/4K3', 'Kd2', 'Nd4')).toEqual([])
  })

  it('does not match a knight attacking two defended pieces of its own value', () => {
    expect(white('4k3/8/2p1p3/1b3b2/8/5N2/8/4K3', 'Kd2', 'Nd4')).toEqual([])
  })

  it('does not match a check that attacks only a pawn besides the king', () => {
    expect(white('4k3/8/p7/3N4/8/8/8/4K3', 'Kd2', 'Nc7+')).toEqual([])
  })

  it('does not match when the forking piece can simply be taken', () => {
    // Qh5+ attacks king and rook, but the rook takes the queen.
    expect(white('4k2r/8/8/8/8/8/8/3QK3', 'Kf2', 'Qh5+')).toEqual([])
  })

  it('does not match an unprotected pawn that one of its targets takes', () => {
    expect(white('4k3/8/3n1b2/8/4P3/8/8/4K3', 'Kd2', 'e5')).toEqual([])
  })
})

describe('missed-pin', () => {
  it('matches a rook pinning a knight to the king', () => {
    expect(white('4k3/4n3/8/8/8/8/8/R5K1', 'Kf2', 'Re1')).toEqual(['missed-pin'])
  })

  it('matches a bishop pinning a knight to the queen', () => {
    expect(white('3qk3/8/5n2/8/8/8/8/2B1K3', 'Kf2', 'Bg5')).toEqual(['missed-pin'])
    expect(black('2b1k3/8/8/8/8/5N2/8/3QK3', 'Kf7', 'Bg4')).toEqual(['missed-pin'])
  })

  it('matches a bishop pinning a rook to the queen, and does not call it a skewer', () => {
    expect(white('3qk3/8/5r2/8/8/8/8/2B1K3', 'Ke2', 'Bg5')).toEqual(['missed-pin'])
  })

  it('does not match a capture that is simply recaptured', () => {
    const bishop = 'r1bqkb1r/ppp1nppp/5n2/3pp1B1/4P3/2NP4/PPP2PPP/R2QKBNR w KQkq - 0 6'
    expect(classifyMistake(flag(bishop, 'a3', 'Bxf6'))).toEqual([])
    expect(black('6k1/8/8/8/6b1/5N2/4N1P1/3QK3', 'Kh8', 'Bxf3')).toEqual([])
  })

  it('does not match when the piece behind is worth no more than the pinning piece', () => {
    // A rook lined up against a defended knight with a rook behind it.
    expect(white('4r1k1/8/4n3/8/8/8/8/R4K2', 'Kg2', 'Re1')).toEqual([])
  })

  it('does not match a pawn in front of the king', () => {
    expect(white('4k3/4p3/8/8/8/8/8/R5K1', 'Kf2', 'Re1')).toEqual([])
  })

  it('does not match when the piece behind is worth less than the one in front', () => {
    expect(white('4n1k1/4q3/8/8/8/8/8/R4K2', 'Kg2', 'Re1')).toEqual([])
  })

  it('does not match a pin that already existed', () => {
    // The bishop pins the knight from h4 already and only steps closer.
    expect(white('3qk3/8/5n2/8/7B/8/8/4K3', 'Kf2', 'Bg5')).toEqual([])
  })

  it('does not match when the pinned piece can trade itself for the pinning piece', () => {
    expect(white('4k3/4r3/8/8/8/8/8/R4K2', 'Kg2', 'Re1')).toEqual([])
  })
})

describe('missed-skewer', () => {
  it('matches a rook check with an undefended rook behind the king', () => {
    expect(white('4r3/8/8/4k3/8/8/8/R5K1', 'Kf2', 'Re1+')).toEqual(['missed-skewer'])
    expect(black('r5k1/8/8/8/4K3/8/8/4R3', 'Kf7', 'Re8+')).toEqual(['missed-skewer'])
  })

  it('does not match a rook trade with check', () => {
    expect(white('3rk2r/8/8/8/8/8/8/3RK3', 'Ke2', 'Rxd8+')).toEqual([])
    expect(black('3rk3/8/8/8/8/8/8/3RK2R', 'Ke7', 'Rxd1+')).toEqual([])
  })

  it('matches a protected bishop attacking the queen with a rook behind it', () => {
    expect(white('7k/8/1r6/8/3q4/8/7B/7K', 'Kg2', 'Bg1')).toEqual(['missed-skewer'])
  })

  it('does not match when the piece behind is defended and worth less than the attacker', () => {
    // After the king steps aside, Rxe8 Bxe8 loses a rook for a knight.
    expect(white('4n3/8/8/4k2b/8/8/8/R5K1', 'Kf2', 'Re1+')).toEqual([])
  })

  it('does not match when the attacking piece can simply be taken', () => {
    expect(white('7k/8/1r6/8/3q4/8/K6B/8', 'Ka3', 'Bg1')).toEqual([])
  })

  it('matches a queen attacking an undefended rook with an undefended knight behind it', () => {
    expect(white('1k6/8/5n2/8/3r4/8/Q7/7K', 'Kg2', 'Qa1')).toEqual(['missed-skewer'])
  })

  it('does not match when the piece in front is defended and worth less than the attacker', () => {
    // The same line, but the c5 pawn protects the rook, so nothing has to move.
    expect(white('1k6/8/5n2/2p5/3r4/8/Q7/7K', 'Kg2', 'Qa1')).toEqual([])
  })

  it('does not match a pin, where the less valuable piece is in front', () => {
    expect(white('4k3/4n3/8/8/8/8/8/R5K1', 'Kf2', 'Re1')).not.toContain('missed-skewer')
  })
})

describe('missed-discovered-attack', () => {
  it('matches a discovered check', () => {
    expect(white('4k3/8/8/8/4N3/8/8/4R1K1', 'Kf2', 'Nc5+')).toEqual(['missed-discovered-attack'])
  })

  it('matches a bishop uncovered against the queen', () => {
    expect(white('4k3/6q1/8/8/3N4/8/1B6/2K5', 'Kd2', 'Nb5')).toEqual(['missed-discovered-attack'])
    expect(black('2k5/1b6/8/3n4/8/8/6Q1/4K3', 'Kd7', 'Nb4')).toEqual(['missed-discovered-attack'])
  })

  it('matches even when the moved piece can be traded off', () => {
    // Nxc6 bxc6 is an even trade, and the bishop on b2 then takes the queen.
    expect(white('4k3/1p4q1/2b5/8/3N4/8/1B6/2K5', 'Kd2', 'Nxc6')).toEqual(['missed-discovered-attack'])
  })

  it('does not match when the moved piece stays on the line', () => {
    expect(white('3q3k/8/8/8/3R4/8/8/3Q2K1', 'Kf2', 'Rd7')).toEqual([])
  })

  it('does not match when the uncovered target is defended and worth less than the attacker', () => {
    expect(white('4k3/4b3/8/8/4N3/8/8/4R1K1', 'Kf2', 'Nc5')).toEqual([])
  })

  it('does not match when the uncovered target is a pawn', () => {
    expect(white('4k3/8/4p3/8/4N3/8/8/4R1K1', 'Kf2', 'Nc5')).toEqual([])
  })
})

describe('classifyMistake', () => {
  it('throws on a malformed position', () => {
    const flagged = flag('r3k3/8/8/N7/8/8/8/4K3 w - - 0 1', 'Kd2', 'Nb3')
    expect(() => classifyMistake({ ...flagged, fenBefore: 'not a fen' })).toThrow()
  })

  it('decides only the mate labels when the played move is not legal', () => {
    const flagged = flag('r3k3/8/8/N7/8/8/8/4K3 w - - 0 1', 'Kd2', 'Nb3', { uci: 'a1a2', missedMate: true })
    expect(classifyMistake(flagged)).toEqual(['missed-mate'])
  })
})
