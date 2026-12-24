// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { legalPosition, play } from '../classify/testHelpers'
import { legals, scandinavian, scholars } from './drillFixtures'
import { buildDrills } from './drills'
import {
  type CaptureBefore,
  captureBefore,
  explainSafeOrBlunder,
  explainSpotThreat,
  findBetterMoveExplainer,
} from './explain'
import type { Drill, FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill } from './types'

/** Turns the squares in a text around: "Nf3" becomes "Nf6". */
function flipRanks(text: string): string {
  return text.replace(/([a-h])([1-8])/g, (_, file, rank) => `${file}${9 - Number(rank)}`)
}

/** The same position with the colours swapped and the board turned around. */
function mirror(fen: string): string {
  const [pieces, turn, castling, enPassant, ...rest] = fen.split(' ')
  const swapped = pieces.replace(/[a-z]/gi, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  )
  const castles = castling.replace(/[a-z]/gi, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  )
  const order = [...castles].sort().join('')
  return [swapped.split('/').reverse().join('/'), turn === 'w' ? 'b' : 'w', order, flipRanks(enPassant), ...rest].join(' ')
}

function uci(fen: string, san: string): string {
  return play(legalPosition(fen), san).lan
}

function betterMove(fen: string, played: string, best: string): FindBetterMoveDrill {
  return {
    kind: 'find-better-move',
    id: 'find-better-move:g:0',
    gameId: 'g',
    ply: 0,
    orientation: fen.includes(' w ') ? 'white' : 'black',
    labels: [],
    fen,
    playedUci: uci(fen, played),
    playedSan: played,
    bestUci: uci(fen, best),
  }
}

/** The text after finding the best move, and the explanation of a wrong attempt (the game move by default). */
function explain(fen: string, played: string, best: string, attempt = played, last?: CaptureBefore) {
  const explainer = findBetterMoveExplainer(betterMove(fen, played, best), () => last)
  return {
    right: explainer.explain(uci(fen, best), true).text,
    wrong: explainer.explain(uci(fen, attempt), false),
  }
}

/**
 * Checks one position with White as the user and the same one with Black.
 * `right` is the text after the best move, `wrong` the one after the attempt.
 */
function both(
  name: string,
  { fen, played, best, attempt }: { fen: string; played: string; best: string; attempt?: string },
  expected: { right?: string; wrong?: string; reply?: string },
) {
  const sides = [
    { side: 'White', turn: (text: string) => text, position: fen },
    { side: 'Black', turn: flipRanks, position: mirror(fen) },
  ]
  it.each(sides)(`${name} ($side)`, ({ turn, position }) => {
    const result = explain(position, turn(played), turn(best), attempt && turn(attempt))
    if (expected.right !== undefined) expect(result.right).toBe(turn(expected.right))
    if (expected.wrong !== undefined) expect(result.wrong.text).toBe(turn(expected.wrong))
    if (expected.reply !== undefined) {
      expect(result.wrong.replyUci && turn(result.wrong.replyUci)).toBe(expected.reply || undefined)
    }
  })
}

describe('mate', () => {
  const backRank = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'
  both('names the mating move, without the mark for mate', { fen: backRank, played: 'Ra7', best: 'Ra8#' }, {
    right: 'Ra8 is checkmate.',
    wrong: 'Ra8 is checkmate.',
    reply: '',
  })

  both('puts a mate in one before a stored best move that does not mate', { fen: backRank, played: 'h3', best: 'Ra7' }, {
    wrong: 'Ra8 is checkmate.',
  })

  it('leaves another mating move to the verdict, which already says that it is mate', () => {
    const fen = '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1'
    const explainer = findBetterMoveExplainer(betterMove(fen, 'h3', 'Ra8#'))
    expect(explainer.explain('b1b8', true).text).toBe('')
  })

  both(
    'says that a move allows mate, and that the best move stops it',
    { fen: '4r1k1/5ppp/8/8/8/8/R4PPP/6K1 w - - 0 1', played: 'Ra7', best: 'h3' },
    {
      right: 'After your game move Ra7, Re1 is checkmate. h3 stops Re1, which is checkmate.',
      wrong: 'After Ra7, Re1 is checkmate. h3 stops Re1, which is checkmate.',
      reply: 'e8e1',
    },
  )

  both(
    'does not call a check mate when the king has a way out',
    { fen: '4r1k1/5ppp/8/8/8/7P/R4PP1/6K1 w - - 0 1', played: 'Ra7', best: 'g3' },
    { right: 'The engine prefers g3 to your game move Ra7.', wrong: '', reply: '' },
  )

  both(
    'says that a check forces mate when every answer allows it',
    { fen: '5r1k/6pp/7N/8/8/1Q6/6PP/6K1 w - - 0 1', played: 'h3', best: 'Qg8+' },
    { wrong: 'h3 does not save your knight on h6: gxh6 wins it for free. Qg8+ forces checkmate on the next move.' },
  )

  both(
    'does not say so when one answer escapes',
    // The bishop can take the queen, and then the rook still guards f7.
    { fen: '5r1k/6pb/7N/8/8/1Q6/6PP/6K1 w - - 0 1', played: 'h3', best: 'Qg8+' },
    { right: 'Your game move h3 does not save your knight on h6: gxh6 wins it for free.' },
  )

  both(
    'says that a wrong move is stalemate, also next to a mate in one',
    { fen: '7k/8/6K1/8/8/8/8/5Q2 w - - 0 1', played: 'Qf7', best: 'Qf8#' },
    { wrong: 'After Qf7 it is stalemate, so the game is a draw. Qf8 is checkmate.', reply: '' },
  )
})

describe('a piece that can be taken', () => {
  both(
    'says that the piece just moved is taken for free',
    { fen: 'k7/8/8/2p5/8/8/2N5/K7 w - - 0 1', played: 'Nd4', best: 'Ne3' },
    { right: 'After your game move Nd4, cxd4 wins your knight for free.', wrong: 'After Nd4, cxd4 wins your knight for free.', reply: 'c5d4' },
  )

  both(
    'does not say "for free" when it can be taken back',
    { fen: 'k7/8/8/2p5/8/4P3/2N5/K7 w - - 0 1', played: 'Nd4', best: 'Na3' },
    { wrong: 'After Nd4, cxd4 wins your knight for a pawn.' },
  )

  both(
    'says nothing about a capture by a pinned pawn',
    { fen: '2k5/8/8/2p5/8/8/4N3/K1R5 w - - 0 1', played: 'Nd4', best: 'Ng3' },
    { wrong: '', reply: '' },
  )

  both(
    'says nothing about a capture that is not legal because of a check',
    // The rook could take the knight on c3, but the check comes first.
    { fen: '2r3k1/5pp1/8/6N1/8/2NB4/5PPP/6K1 w - - 0 1', played: 'Bh7+', best: 'Nce4' },
    { wrong: 'Nce4 gets the knight out of danger.', reply: '' },
  )

  both(
    'says nothing about an even trade',
    { fen: 'k7/8/5n2/8/2P5/2N5/8/K7 w - - 0 1', played: 'Nd5', best: 'Kb2' },
    { wrong: '', reply: '' },
  )

  both(
    'names a piece that lost its last guard',
    { fen: '2r3k1/5ppp/8/8/2B5/8/3N1PPP/6K1 w - - 0 1', played: 'Nf3', best: 'h3' },
    { wrong: 'Nf3 leaves your bishop on c4 undefended: Rxc4 wins it for free.', reply: 'c8c4' },
  )

  both(
    'does not when another piece still guards it',
    { fen: '2r3k1/5ppp/8/8/2B5/1P6/3N1PPP/6K1 w - - 0 1', played: 'Nf3', best: 'h3' },
    { wrong: '', reply: '' },
  )

  const attacked = '2r3k1/5ppp/8/8/2B5/8/1P3PPP/6K1 w - - 0 1'
  both('says that a piece was already attacked and is not saved', { fen: attacked, played: 'h3', best: 'Bb3' }, {
    right: 'Your game move h3 does not save your bishop on c4: Rxc4 wins it for free. Bb3 gets the bishop out of danger.',
    wrong: 'h3 does not save your bishop on c4: Rxc4 wins it for free. Bb3 gets the bishop out of danger.',
  })
  both('says that the best move protects it', { fen: attacked, played: 'h3', best: 'b3' }, {
    wrong: 'h3 does not save your bishop on c4: Rxc4 wins it for free. b3 protects the bishop on c4.',
  })
  both('leaves out a loss that the best move does not prevent either', { fen: attacked, played: 'h3', best: 'g3' }, {
    right: 'The engine prefers g3 to your game move h3.',
    wrong: '',
    reply: '',
  })
  both(
    'does not call a piece safe on a square where it can be taken',
    { fen: '2r3k1/5ppp/4p3/8/2B5/8/1P3PPP/6K1 w - - 0 1', played: 'h3', best: 'Bd5' },
    { right: 'Your game move h3 does not save your bishop on c4: Rxc4 wins it for free.' },
  )
  both(
    'does not call a piece safe because its loss was not proven',
    // After Nf6 the queen still takes the rook, and Black then wins a knight elsewhere.
    { fen: 'rn1qkbnr/2p1pp2/pp6/3N2pQ/1P5P/4P1P1/P1PP1P2/R1B1KbN1 b Qkq - 0 8', played: 'a5', best: 'Nf6' },
    { right: 'Your game move a5 does not save your rook on h8: Qxh8 wins it for free.' },
  )

  both(
    'sets what the move took against the loss',
    { fen: 'k7/8/4p3/3p4/8/8/8/K2Q4 w - - 0 1', played: 'Qxd5', best: 'Kb1' },
    { wrong: 'After Qxd5+, exd5 wins your queen, and you only got a pawn for it.' },
  )
  both(
    'says nothing when the move took as much as it loses',
    { fen: 'k7/8/4p3/3b4/8/8/6B1/K7 w - - 0 1', played: 'Bxd5+', best: 'Kb1' },
    { wrong: '', reply: '' },
  )
})

describe('a piece that can be taken, near misses', () => {
  both(
    'does not say "undefended" when a pinned pawn is left as a guard',
    { fen: '1rr3k1/5ppp/8/8/2B5/1P6/3N1PPP/1K6 w - - 0 1', played: 'Nf3', best: 'h3' },
    { wrong: 'After Nf3, Rxc4 wins your bishop for free.' },
  )
  both(
    'does not say that a move left a piece undefended that never had a guard',
    { fen: '2r3k1/5ppp/8/2N5/2BP4/8/5PPP/6K1 w - - 0 1', played: 'Nb7', best: 'h3' },
    { wrong: 'After Nb7, Rxc4 wins your bishop for free.' },
  )
  both(
    'does not say that a piece is safe when it is only bait',
    // Rxc4 would leave the rook on d8 to White, but nothing guards the bishop.
    { fen: '2rr2k1/5pp1/7p/8/2B5/8/1P3PPP/5RK1 w - - 0 1', played: 'h3', best: 'Rd1' },
    { right: 'Your game move h3 does not save your bishop on c4: Rxc4 wins it for free.' },
  )
  both(
    'says nothing when what is left on the board cannot win',
    { fen: 'n7/8/8/4k3/8/8/2N5/K7 w - - 0 1', played: 'Nd4', best: 'Na3' },
    { wrong: '', reply: '' },
  )
})

describe('stopping mate, near misses', () => {
  both(
    'a check only puts the mate off',
    { fen: '4r1k1/5pp1/8/8/8/8/R1B2PPP/6K1 w - - 0 1', played: 'Ra7', best: 'Bh7+' },
    { right: 'After your game move Ra7, Re1 is checkmate.' },
  )
  both(
    'the mate is still there',
    { fen: '4r1k1/5ppp/8/8/8/8/R4PPP/6K1 w - - 0 1', played: 'Ra7', best: 'Rb2' },
    { right: 'After your game move Ra7, Re1 is checkmate.' },
  )
})

describe('the wrong attempt of the user', () => {
  both(
    'that drops a piece is not discussed when there was a mate in one',
    { fen: '6k1/5ppp/1p6/8/8/8/5PPP/R5K1 w - - 0 1', played: 'h3', best: 'Ra8#', attempt: 'Ra5' },
    { wrong: 'Ra8 is checkmate.', reply: '' },
  )
  it('that is right but has nothing to explain gets no sentence', () => {
    const explainer = findBetterMoveExplainer(betterMove('6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1', 'h3', 'g3'))
    expect(explainer.explain('f2f3', true).text).toBe('')
  })

  const fen = '4r1k1/5ppp/2p5/8/8/1N6/5PPP/R5K1 w - - 0 1'
  both('is explained instead of the game move', { fen, played: 'Nd4', best: 'h3', attempt: 'Ra7' }, {
    wrong: 'After Ra7, Re1 is checkmate.',
    reply: 'e8e1',
  })
  both('falls back on what the best move does', { fen: '6k1/3b4/8/8/8/8/3R1PPP/6K1 w - - 0 1', played: 'g3', best: 'Rxd7', attempt: 'h3' }, {
    wrong: 'Rxd7 wins a bishop for free.',
    reply: '',
  })
  it('that is right is explained itself', () => {
    const position = '6k1/8/8/b7/8/8/3R1PPP/R5K1 w - - 0 1'
    const explainer = findBetterMoveExplainer(betterMove(position, 'h3', 'Rd8+'))
    expect(explainer.explain('a1a5', true).text).toBe(
      'Your game move h3 does not save your rook on d2: Bxd2 wins it for free. Rxa5 wins a bishop for free.',
    )
  })
})

describe('what the best move wins', () => {
  both(
    'a piece for free',
    { fen: '6k1/5ppp/8/3b4/8/8/5PPP/3Q2K1 w - - 0 1', played: 'h3', best: 'Qxd5' },
    { right: 'Qxd5 wins a bishop for free.' },
  )
  both(
    'a rook for a knight',
    { fen: '6k1/2p5/3r4/8/4N3/8/5PPP/6K1 w - - 0 1', played: 'h3', best: 'Nxd6' },
    { right: 'Nxd6 wins a rook for a knight.' },
  )
  both(
    'no "rook for a knight" when the knight is not taken but a bishop is',
    { fen: '6k1/5pp1/3r3p/8/B3N2r/8/5PP1/6K1 w - - 0 1', played: 'f3', best: 'Nxd6' },
    { right: 'Nxd6 gets the knight out of danger.' },
  )
  both(
    'a piece that cannot well be taken back',
    { fen: '3q2k1/5ppp/8/3n4/8/1B6/5PPP/3R2K1 w - - 0 1', played: 'h3', best: 'Bxd5' },
    { right: 'Bxd5 wins a knight, and taking back does not help.' },
  )
  both(
    'nothing when the same amount is lost elsewhere',
    { fen: '6k1/5pp1/7p/3b4/N6r/8/5PP1/3Q2K1 w - - 0 1', played: 'f3', best: 'Qxd5' },
    { right: 'The engine prefers Qxd5 to your game move f3.' },
  )
  both(
    'nothing when it allows mate',
    { fen: '4r1k1/5ppp/8/3b4/8/8/5PPP/3Q2K1 w - - 0 1', played: 'Qa1', best: 'Qxd5' },
    { right: 'The engine prefers Qxd5 to your game move Qa1.' },
  )
  both(
    'nothing when a check wins the piece back',
    // Bxb5 takes a pawn, but Qb6+ attacks the king and the bishop at once.
    { fen: '3q2k1/5pp1/3p3p/1p6/8/3B4/6PP/6K1 w - - 0 1', played: 'h3', best: 'Bxb5' },
    { right: 'The engine prefers Bxb5 to your game move h3.' },
  )
  both(
    'a pawn en passant',
    { fen: 'k7/8/8/3pP3/8/8/8/K7 w - d6 0 1', played: 'Kb1', best: 'exd6' },
    { right: 'exd6 wins a pawn for free.' },
  )
  both(
    'a new queen',
    { fen: '8/k3P3/8/8/8/8/8/K7 w - - 0 1', played: 'Kb1', best: 'e8=Q' },
    { right: 'e8=Q makes a new queen, and it cannot be won back.' },
  )
  both(
    'no new queen when it is taken',
    { fen: '7r/k3P3/8/8/8/8/8/K7 w - - 0 1', played: 'Kb1', best: 'e8=Q' },
    { right: 'The engine prefers e8=Q to your game move Kb1.' },
  )
  both(
    'nothing when the game move won the same',
    { fen: '6k1/5pp1/7p/3b4/8/1B6/5PPP/3Q2K1 w - - 0 1', played: 'Bxd5', best: 'Qxd5' },
    { right: 'The engine prefers Qxd5 to your game move Bxd5.' },
  )

  it('calls a recapture taking back, not a win', () => {
    const fen = '6k1/5ppp/8/3b4/8/8/5PPP/3Q2K1 w - - 0 1'
    expect(explain(fen, 'h3', 'Qxd5', 'h3', { to: 'd5', lost: 'n' }).right).toBe(
      'Qxd5 takes back: a bishop for the knight you just lost.',
    )
    expect(explain(fen, 'h3', 'Qxd5', 'h3', { to: 'a1', lost: 'n' }).right).toBe('Qxd5 wins a bishop for free.')
    const trade = '6k1/2p5/3r4/8/4N3/8/5PPP/6K1 w - - 0 1'
    expect(explain(trade, 'h3', 'Nxd6', 'h3', { to: 'd6', lost: 'q' }).right).not.toContain('wins')
  })
})

describe('attacks', () => {
  it('no fork when one move saves both pieces', () => {
    // Be6 leaves the square and guards the other bishop.
    const { right } = explain('6k1/5ppp/2N5/8/2b3b1/8/5PPP/6K1 w - - 0 1', 'h4', 'Ne5')
    expect(right).toMatch(/^Ne5 attacks the bishop on [cg]4\.$/)
  })
  both(
    'no attack by a piece that can be traded',
    { fen: '3q2k1/5ppn/8/8/7P/5N2/8/2B3K1 w - - 0 1', played: 'Kg2', best: 'Bg5' },
    { right: 'The engine prefers Bg5 to your game move Kg2.' },
  )
  both(
    'no new attack on a piece that could already be taken',
    { fen: '6k1/3b4/8/8/8/8/3R1PPP/6K1 w - - 0 1', played: 'h3', best: 'Rd3' },
    { right: 'The engine prefers Rd3 to your game move h3.' },
  )
  both(
    'no new pin when it was there before',
    { fen: '4k3/1p6/2n5/1B6/8/8/8/4K3 w - - 0 1', played: 'Kd2', best: 'Ba4' },
    { right: 'The engine prefers Ba4 to your game move Kd2.' },
  )
  both(
    'no fork by the opponent that the best move allows as well',
    { fen: '6k1/8/8/8/3n4/8/6PP/R3K3 w - - 0 1', played: 'h3', best: 'g3' },
    { wrong: '', reply: '' },
  )
  both(
    'no fork by the opponent after the user has won something',
    { fen: '6k1/8/8/8/3n4/7b/6PP/R3K3 w - - 0 1', played: 'gxh3', best: 'Kd2' },
    { wrong: '', reply: '' },
  )
  both(
    'a fork',
    { fen: 'r3k3/8/8/3N4/8/8/7P/4K3 w q - 0 1', played: 'Ne3', best: 'Nc7+' },
    { right: 'Nc7+ attacks the king and the rook at once.' },
  )
  both(
    'no fork when the knight is simply taken',
    { fen: 'rb2k3/8/8/3N4/8/8/7P/4K3 w q - 0 1', played: 'Ne3', best: 'Nc7+' },
    { right: 'The engine prefers Nc7+ to your game move Ne3.' },
  )
  both(
    'no fork when it can be traded',
    { fen: 'rb2k3/8/8/3N4/5B2/8/7P/4K3 w q - 0 1', played: 'h3', best: 'Nc7+' },
    { right: 'The engine prefers Nc7+ to your game move h3.' },
  )
  both(
    'a fork by the opponent',
    { fen: '6k1/8/8/8/3n4/8/6PP/R3K3 w - - 0 1', played: 'h3', best: 'Kd2' },
    { wrong: 'After h3, Nc2+ attacks your king and your rook at once.', reply: 'd4c2' },
  )
  both(
    'an attack on the queen',
    { fen: '3q2k1/5ppp/8/8/7P/8/8/2B3K1 w - - 0 1', played: 'Kg2', best: 'Bg5' },
    { right: 'Bg5 attacks the queen on d8.' },
  )
  both(
    'no attack by a piece that can be taken',
    { fen: '3q2k1/5ppp/8/8/8/8/7P/2B3K1 w - - 0 1', played: 'Kg2', best: 'Bg5' },
    { right: 'The engine prefers Bg5 to your game move Kg2.' },
  )
  both(
    'a threat of mate',
    { fen: '6k1/5ppp/8/8/8/8/5PPP/5RK1 w - - 0 1', played: 'h3', best: 'Rd1' },
    { right: 'Rd1 threatens Rd8, which would be checkmate.' },
  )
  both(
    'a pin',
    { fen: '4k3/1p6/2n5/8/8/8/8/4KB2 w - - 0 1', played: 'Kd2', best: 'Bb5' },
    { right: 'Bb5 pins the knight on c6 to the king.' },
  )
  both(
    'no pin when the piece behind is not the king',
    { fen: '3bk3/1p6/2n5/8/8/8/8/4KB2 w - - 0 1', played: 'Kd2', best: 'Bg2' },
    { right: 'The engine prefers Bg2 to your game move Kd2.' },
  )
})

function drillsOf(fixture: ReturnType<typeof scandinavian>): Drill[] {
  return buildDrills(fixture.game, fixture.analysis, fixture.mistakes)
}

describe('the threat', () => {
  const threat = (threatFen: string, move: string) => {
    const drill: SpotThreatDrill = {
      kind: 'spot-threat',
      id: 'spot-threat:g:0',
      gameId: 'g',
      ply: 0,
      orientation: 'white',
      labels: [],
      fen: threatFen,
      threatFen,
      threats: [uci(threatFen, move)],
    }
    return explainSpotThreat(drill, drill.threats[0]).text
  }

  it('says what it wins', () => {
    const drill = drillsOf(scandinavian()).find((each) => each.kind === 'spot-threat')
    if (drill?.kind !== 'spot-threat') throw new Error('No threat drill')
    expect(explainSpotThreat(drill, 'b5c4').text).toBe('bxc4 wins your bishop, and taking back does not help.')
  })
  it('says that it is mate', () => {
    expect(threat('4r1k1/5ppp/8/8/8/8/R4PPP/6K1 b - - 0 1', 'Re1#')).toBe('Re1 is checkmate.')
  })
  it('only says what is taken when the win cannot be shown', () => {
    expect(threat('r5k1/5ppp/8/8/N7/8/6B1/6K1 b - - 0 1', 'Rxa4')).toBe('Rxa4 wins your knight for free.')
    // Here the queen takes the bishop on h4 in return.
    expect(threat('r5k1/5ppp/8/8/N6b/8/5PP1/4Q1K1 b - - 0 1', 'Rxa4')).toBe('Rxa4 takes your knight on a4.')
  })
})

describe('safe or blunder', () => {
  const candidate = (fen: string, san: string, refutation?: string): SafeOrBlunderDrill => ({
    kind: 'safe-or-blunder',
    id: 'safe-or-blunder:g:0',
    gameId: 'g',
    ply: 0,
    orientation: 'white',
    labels: [],
    fen,
    candidateUci: uci(fen, san),
    candidateSan: san,
    isBlunder: refutation !== undefined,
    ...(refutation ? { refutationUci: refutation } : {}),
  })
  const attacked = '2r3k1/5ppp/8/8/2B5/8/1P3PPP/6K1 w - - 0 1'

  it('says how the reply punishes a blunder', () => {
    expect(explainSafeOrBlunder(candidate(attacked, 'h3', 'c8c4'))).toEqual({
      text: 'h3 does not save your bishop on c4: Rxc4 wins it for free.',
      replyUci: 'c8c4',
    })
  })
  it('does not name another reply than the one shown on the board', () => {
    expect(explainSafeOrBlunder(candidate(attacked, 'h3', 'c8d8')).text).toBe('')
  })
  it('says that nothing can be won after a safe move', () => {
    expect(explainSafeOrBlunder(candidate(attacked, 'Bb3')).text).toBe(
      'After Bb3 your opponent has no mate in one and no capture that wins anything.',
    )
  })
  it('calls a capture that can be taken back an even trade', () => {
    expect(explainSafeOrBlunder(candidate('k7/8/4p3/3b4/8/8/6B1/K7 w - - 0 1', 'Bxd5+')).text).toBe(
      'Bxd5+ is an even trade at worst.',
    )
  })
  it('does not call a move safe that is not', () => {
    expect(explainSafeOrBlunder(candidate(attacked, 'h3')).text).toBe('')
    expect(explainSafeOrBlunder(candidate('4r1k1/5ppp/8/8/8/8/R4PPP/6K1 w - - 0 1', 'Ra7')).text).toBe('')
  })
})

describe('real games', () => {
  it.each([
    ['scandinavian', scandinavian()],
    ['scholars', scholars()],
    ['legals', legals()],
  ])('gives a sentence for every drill: %s', (_, fixture) => {
    const drills = drillsOf(fixture)
    expect(drills.length).toBeGreaterThan(0)
    for (const drill of drills) {
      const { text } =
        drill.kind === 'find-better-move'
          ? findBetterMoveExplainer(drill).explain(drill.bestUci, true)
          : drill.kind === 'spot-threat'
            ? explainSpotThreat(drill, drill.threats[0])
            : explainSafeOrBlunder(drill)
      expect(text, drill.id).not.toBe('')
    }
  })

  it('changes no answer by preparing it', () => {
    for (const drill of drillsOf(scandinavian())) {
      if (drill.kind !== 'find-better-move') continue
      const prepared = findBetterMoveExplainer(drill)
      prepared.prepare.forEach((part) => part())
      prepared.consider(drill.playedUci)
      expect(prepared.explain(drill.playedUci, false)).toEqual(
        findBetterMoveExplainer(drill).explain(drill.playedUci, false),
      )
    }
  })
})

describe('captureBefore', () => {
  it('names the square and the piece that the move before took', () => {
    expect(captureBefore('e4 d5 exd5 Qxd5 Nc3', 4)).toEqual({ to: 'd5', lost: 'p' })
    expect(captureBefore('e4 d5 exd5 Qxd5 Nc3', 5)).toBeUndefined()
    expect(captureBefore('e4 d5', 0)).toBeUndefined()
    expect(captureBefore('e4 e4', 2)).toBeUndefined()
  })
})

it('mirrors positions correctly', () => {
  expect(mirror(new Chess().fen())).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1')
})
