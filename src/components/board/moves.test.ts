// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  describeArrows,
  describePieces,
  describePosition,
  fenAfter,
  inCheck,
  isPromotion,
  legalDests,
  normaliseSan,
  parseTypedMove,
  parseUci,
  promotionPreviewFen,
  sideToMove,
  toUci,
  uciToSan,
} from './moves'

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const CASTLING = 'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 0 1'
const EN_PASSANT = 'rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3'
/** The knight on c3 is pinned to the king by the bishop on b4. */
const PINNED = 'rnbqk1nr/pppp1ppp/8/4p3/1b1PP3/2N5/PPP2PPP/R1BQKBNR w KQkq - 0 1'
/** White is in check from the queen on h4. */
const IN_CHECK = 'rnb1kbnr/pppp1ppp/8/4p3/5P1q/5N2/PPPPP1PP/RNBQKB1R w KQkq - 0 1'
const PROMOTION = '5n2/4P1k1/8/8/8/8/6K1/8 w - - 0 1'
const FOOLS_MATE = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'
/** Both the b-pawn and the bishop can take on c3. */
const B_PAWN_OR_BISHOP = '4k3/8/8/8/8/2n5/1P1B4/4K3 w - - 0 1'
const STALEMATE = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'

function sorted(squares: string[] | undefined) {
  return squares?.toSorted()
}

describe('legalDests', () => {
  it('lists the twenty first moves', () => {
    const dests = legalDests(START)
    expect(dests.size).toBe(10)
    expect(sorted(dests.get('e2'))).toEqual(['e3', 'e4'])
    expect(sorted(dests.get('g1'))).toEqual(['f3', 'h3'])
    expect(dests.has('e1')).toBe(false)
    expect(dests.has('e7')).toBe(false)
    expect([...dests.values()].flat()).toHaveLength(20)
  })

  it('gives castling as the two-square move of the king', () => {
    expect(sorted(legalDests(CASTLING).get('e1'))).toEqual(['c1', 'd1', 'e2', 'f1', 'g1'])
    // Without the right to castle the king only steps.
    expect(sorted(legalDests(CASTLING.replace('KQkq', 'kq')).get('e1'))).toEqual(['d1', 'e2', 'f1'])
  })

  it('includes the en passant capture', () => {
    expect(sorted(legalDests(EN_PASSANT).get('d4'))).toEqual(['d3', 'e3'])
    expect(sorted(legalDests(EN_PASSANT.replace(' e3 ', ' - ')).get('d4'))).toEqual(['d3'])
  })

  it('leaves out a pinned piece', () => {
    const dests = legalDests(PINNED)
    expect(dests.has('c3')).toBe(false)
    expect(dests.has('g1')).toBe(true)
  })

  it('allows only moves that answer a check', () => {
    const dests = legalDests(IN_CHECK)
    expect([...dests.keys()].toSorted()).toEqual(['f3', 'g2'])
    expect(dests.get('g2')).toEqual(['g3'])
    expect(dests.get('f3')).toEqual(['h4'])
  })

  it('lists a promotion square once, not once for each piece', () => {
    expect(sorted(legalDests(PROMOTION).get('e7'))).toEqual(['e8', 'f8'])
  })

  it('is empty when the game is over or the FEN is not valid', () => {
    expect(legalDests(FOOLS_MATE).size).toBe(0)
    expect(legalDests(STALEMATE).size).toBe(0)
    expect(legalDests('not a fen').size).toBe(0)
  })
})

describe('UCI conversion', () => {
  it('builds and splits moves, with and without a promotion', () => {
    expect(toUci('g1', 'f3')).toBe('g1f3')
    expect(toUci('e7', 'e8', 'q')).toBe('e7e8q')
    expect(parseUci('g1f3')).toEqual({ from: 'g1', to: 'f3' })
    expect(parseUci('e7e8n')).toEqual({ from: 'e7', to: 'e8', promotion: 'n' })
    expect(parseUci('Nf3')).toBeNull()
    expect(parseUci('e7e8k')).toBeNull()
    expect(parseUci('i1f3')).toBeNull()
  })

  it('knows which moves promote', () => {
    expect(isPromotion(PROMOTION, 'e7', 'e8')).toBe(true)
    expect(isPromotion(PROMOTION, 'e7', 'f8')).toBe(true)
    expect(isPromotion(PROMOTION, 'g2', 'g3')).toBe(false)
    // A pawn that cannot legally reach the last rank does not promote.
    expect(isPromotion(PROMOTION, 'e7', 'd8')).toBe(false)
    expect(isPromotion(START, 'e2', 'e4')).toBe(false)
  })

  it('plays a move and names it', () => {
    expect(fenAfter(START, 'e2e4')).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1')
    expect(fenAfter(CASTLING, 'e1g1')).toBe('r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R4RK1 b kq - 1 1')
    expect(fenAfter(EN_PASSANT, 'd4e3')).toBe('rnbqkbnr/ppp1pppp/8/8/8/4p3/PPPP1PPP/RNBQKBNR w KQkq - 0 4')
    expect(fenAfter(PROMOTION, 'e7f8n')).toBe('5N2/6k1/8/8/8/8/6K1/8 b - - 0 1')
    expect(fenAfter(START, 'e2e5')).toBeNull()
    expect(fenAfter(PROMOTION, 'e7e8')).toBeNull()
    expect(fenAfter(START, 'e2e4q')).toBeNull()
    expect(uciToSan(START, 'g1f3')).toBe('Nf3')
    expect(uciToSan(CASTLING, 'e1c1')).toBe('O-O-O')
    expect(uciToSan(PROMOTION, 'e7e8q')).toBe('e8=Q')
    expect(uciToSan(START, 'e2e5')).toBeNull()
  })

  it('shows the pawn on its target square while the picker is open', () => {
    expect(promotionPreviewFen(PROMOTION, 'e7', 'e8')).toBe('4Pn2/6k1/8/8/8/8/6K1/8 w - - 0 1')
    expect(promotionPreviewFen(PROMOTION, 'e7', 'f8')).toBe('5P2/6k1/8/8/8/8/6K1/8 w - - 0 1')
  })
})

describe('parseTypedMove', () => {
  it('reads SAN and UCI', () => {
    expect(parseTypedMove(START, 'Nf3')).toEqual({ ok: true, uci: 'g1f3' })
    expect(parseTypedMove(START, ' g1f3 ')).toEqual({ ok: true, uci: 'g1f3' })
    expect(parseTypedMove(START, 'E2E4')).toEqual({ ok: true, uci: 'e2e4' })
    expect(parseTypedMove(START, 'e4')).toEqual({ ok: true, uci: 'e2e4' })
    expect(parseTypedMove(EN_PASSANT, 'dxe3')).toEqual({ ok: true, uci: 'd4e3' })
  })

  it('reads castling in every usual spelling', () => {
    expect(parseTypedMove(CASTLING, 'O-O')).toEqual({ ok: true, uci: 'e1g1' })
    expect(parseTypedMove(CASTLING, '0-0')).toEqual({ ok: true, uci: 'e1g1' })
    expect(parseTypedMove(CASTLING, '0-0-0')).toEqual({ ok: true, uci: 'e1c1' })
    expect(parseTypedMove(CASTLING, 'e1c1')).toEqual({ ok: true, uci: 'e1c1' })
  })

  it('reads promotions and asks for the piece when it is missing', () => {
    expect(parseTypedMove(PROMOTION, 'e8=Q')).toEqual({ ok: true, uci: 'e7e8q' })
    expect(parseTypedMove(PROMOTION, 'exf8=N')).toEqual({ ok: true, uci: 'e7f8n' })
    expect(parseTypedMove(PROMOTION, 'e7e8r')).toEqual({ ok: true, uci: 'e7e8r' })
    expect(parseTypedMove(PROMOTION, 'e7e8')).toEqual({
      ok: false,
      error: 'Add the piece to promote to, for example e7e8q.',
    })
  })

  it('reads SAN typed without care for capitals', () => {
    expect(parseTypedMove(START, 'nf3')).toEqual({ ok: true, uci: 'g1f3' })
    expect(parseTypedMove(START, 'NF3')).toEqual({ ok: true, uci: 'g1f3' })
    expect(parseTypedMove(START, 'E4')).toEqual({ ok: true, uci: 'e2e4' })
    expect(parseTypedMove(CASTLING, 'kf1')).toEqual({ ok: true, uci: 'e1f1' })
    expect(parseTypedMove(CASTLING, 'RD1')).toEqual({ ok: true, uci: 'a1d1' })
    expect(parseTypedMove(CASTLING, 'qe2')).toEqual({ ok: true, uci: 'd2e2' })
    expect(parseTypedMove(IN_CHECK, 'nxh4')).toEqual({ ok: true, uci: 'f3h4' })
    for (const short of ['o-o', 'O-o', '0-0', 'o-0']) {
      expect(parseTypedMove(CASTLING, short)).toEqual({ ok: true, uci: 'e1g1' })
    }
    for (const long of ['o-o-o', 'O-O-o', '0-0-0', 'O-0-o']) {
      expect(parseTypedMove(CASTLING, long)).toEqual({ ok: true, uci: 'e1c1' })
    }
    expect(parseTypedMove(PROMOTION, 'e8=q')).toEqual({ ok: true, uci: 'e7e8q' })
    expect(parseTypedMove(PROMOTION, 'e8q')).toEqual({ ok: true, uci: 'e7e8q' })
    expect(parseTypedMove(PROMOTION, 'e8Q+')).toEqual({ ok: true, uci: 'e7e8q' })
    expect(parseTypedMove(PROMOTION, 'EXF8N')).toEqual({ ok: true, uci: 'e7f8n' })
    expect(parseTypedMove(PROMOTION, 'exf8=b')).toEqual({ ok: true, uci: 'e7f8b' })
  })

  it('keeps a lower-case b for the pawn and an upper-case B for the bishop', () => {
    expect(parseTypedMove(B_PAWN_OR_BISHOP, 'bxc3')).toEqual({ ok: true, uci: 'b2c3' })
    expect(parseTypedMove(B_PAWN_OR_BISHOP, 'Bxc3')).toEqual({ ok: true, uci: 'd2c3' })
    expect(parseTypedMove(B_PAWN_OR_BISHOP, 'BXC3')).toEqual({ ok: true, uci: 'd2c3' })
    expect(parseTypedMove(B_PAWN_OR_BISHOP, 'b3')).toEqual({ ok: true, uci: 'b2b3' })
    expect(parseTypedMove(B_PAWN_OR_BISHOP, 'Be3')).toEqual({ ok: true, uci: 'd2e3' })
    expect(parseTypedMove(B_PAWN_OR_BISHOP, 'be3')).toEqual({ ok: false, error: 'be3 is not a legal move here.' })
  })

  it('asks for the piece when a bare promotion is typed in SAN', () => {
    expect(parseTypedMove(PROMOTION, 'e8')).toEqual({
      ok: false,
      error: 'Add the piece to promote to, for example e8=Q.',
    })
    expect(parseTypedMove(PROMOTION, 'EXF8')).toEqual({
      ok: false,
      error: 'Add the piece to promote to, for example exf8=Q.',
    })
    expect(parseTypedMove(PROMOTION, 'd8')).toEqual({ ok: false, error: 'd8 is not a legal move here.' })
  })

  it('rejects text shaped like UCI with something wrong after it', () => {
    expect(parseTypedMove(PROMOTION, 'e7e8k')).toEqual({ ok: false, error: 'e7e8k is not a legal move here.' })
    expect(parseTypedMove(PROMOTION, 'e7e8qq')).toEqual({ ok: false, error: 'e7e8qq is not a legal move here.' })
    expect(parseTypedMove(PROMOTION, 'E7E8Q')).toEqual({ ok: true, uci: 'e7e8q' })
    expect(parseTypedMove(START, 'e2e4x')).toEqual({ ok: false, error: 'e2e4x is not a legal move here.' })
    expect(parseTypedMove(START, 'e2e4q')).toEqual({ ok: false, error: 'e2e4q is not a legal move here.' })
  })

  it('tidies SAN', () => {
    expect(normaliseSan('nf3')).toBe('Nf3')
    expect(normaliseSan('NXE5+')).toBe('Nxe5+')
    expect(normaliseSan('bxc3')).toBe('bxc3')
    expect(normaliseSan('Bxc3')).toBe('Bxc3')
    expect(normaliseSan('a8q')).toBe('a8=Q')
    expect(normaliseSan('bxa1=n#')).toBe('bxa1=N#')
    expect(normaliseSan('0-0-0+')).toBe('O-O-O+')
    expect(normaliseSan('Nb8')).toBe('Nb8')
  })

  it('rejects illegal and empty input', () => {
    expect(parseTypedMove(START, 'e2e5')).toEqual({ ok: false, error: 'e2e5 is not a legal move here.' })
    expect(parseTypedMove(START, 'Ke2')).toEqual({ ok: false, error: 'Ke2 is not a legal move here.' })
    expect(parseTypedMove(PINNED, 'Nd5')).toEqual({ ok: false, error: 'Nd5 is not a legal move here.' })
    expect(parseTypedMove(IN_CHECK, 'e4')).toEqual({ ok: false, error: 'e4 is not a legal move here.' })
    expect(parseTypedMove(START, 'hello')).toEqual({ ok: false, error: 'hello is not a legal move here.' })
    expect(parseTypedMove(START, '  ')).toEqual({ ok: false, error: 'Type a move, for example Nf3 or g1f3.' })
    expect(parseTypedMove('not a fen', 'e4')).toEqual({ ok: false, error: 'This position cannot be played.' })
  })
})

describe('position facts', () => {
  it('reads the side to move and check from the FEN', () => {
    expect(sideToMove(START)).toBe('white')
    expect(sideToMove(EN_PASSANT)).toBe('black')
    expect(inCheck(IN_CHECK)).toBe(true)
    expect(inCheck(START)).toBe(false)
    expect(inCheck('not a fen')).toBe(false)
  })

  it('describes the position for screen readers', () => {
    expect(describePosition(START)).toBe('White to move.')
    expect(describePosition(EN_PASSANT, 'e2e4', 'e4')).toBe('Last move: e4. Black to move.')
    expect(describePosition(EN_PASSANT, 'e2e4')).toBe('Last move: pawn e2 to e4. Black to move.')
    expect(describePosition(IN_CHECK, 'd8h4', 'Qh4+')).toBe('Last move: Qh4+. White is in check and to move.')
    expect(describePosition(FOOLS_MATE, 'd8h4')).toBe('Last move: queen d8 to h4. Checkmate. White has lost.')
    expect(describePosition(STALEMATE)).toBe('Stalemate. Black has no legal move.')
    expect(describePosition('8/8/4k3/8/8/4K3/8/8 w - - 0 1')).toBe('The game is drawn.')
    expect(describePosition('not a fen')).toBe('The position cannot be shown.')
  })

  it('lists where the pieces stand', () => {
    expect(describePieces(PROMOTION)).toBe('White: king g2, pawn e7. Black: king g7, knight f8.')
    expect(describePieces(START)).toBe(
      'White: king e1, queen d1, rooks a1 and h1, bishops c1 and f1, knights b1 and g1, ' +
        'pawns a2, b2, c2, d2, e2, f2, g2 and h2. ' +
        'Black: king e8, queen d8, rooks a8 and h8, bishops c8 and f8, knights b8 and g8, ' +
        'pawns a7, b7, c7, d7, e7, f7, g7 and h7.',
    )
    expect(describePieces('not a fen')).toBe('')
  })

  it('puts the arrows in words', () => {
    expect(
      describeArrows([
        { uci: 'e2e4', tone: 'good', label: 'best move' },
        { uci: 'g1h3', tone: 'bad' },
        { uci: 'd2d4', tone: 'good' },
        { uci: 'e7e8q', tone: 'neutral' },
        { uci: 'nonsense', tone: 'good' },
      ]),
    ).toBe('Arrow: e2 to e4, best move. Arrow: g1 to h3, bad move. Arrow: d2 to d4, good move. Arrow: e7 to e8.')
    expect(describeArrows([])).toBe('')
  })
})
