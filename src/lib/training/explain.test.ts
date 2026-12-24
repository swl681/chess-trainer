// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { legalPosition, play } from '../classify/testHelpers'
import { legals, scandinavian, scholars } from './drillFixtures'
import { buildDrills } from './drills'
import {
  type CaptureBefore,
  type Explanation,
  captureBefore as captureBeforeWork,
  explainSafeOrBlunder as explainSafeOrBlunderWork,
  explainSpotThreat as explainSpotThreatWork,
  findBetterMoveExplainer as makeExplainer,
} from './explain'
import type { PositionEval } from '../analysis/types'
import { type Work, runNow } from '../slices'
import type { Drill, FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill } from './types'

/** The explainer with its work done at once. */
function findBetterMoveExplainer(drill: FindBetterMoveDrill, last?: () => CaptureBefore | undefined) {
  // eslint-disable-next-line require-yield
  const find = function* (): Work<CaptureBefore | undefined> {
    return last?.()
  }
  const explainer = makeExplainer(drill, last && find)
  return {
    prepare: () => runNow(explainer.prepare()),
    explain: (attempt: string, correct: boolean, searched?: { attempt: PositionEval; best: PositionEval }): Explanation =>
      runNow(explainer.explain(attempt, { correct, searched })),
  }
}

const captureBefore = (moves: string, ply: number) => runNow(captureBeforeWork(moves, ply))
const explainSpotThreat = (drill: SpotThreatDrill, threat: string) => runNow(explainSpotThreatWork(drill, threat))
const explainSafeOrBlunder = (drill: SafeOrBlunderDrill, last?: CaptureBefore) => {
  // eslint-disable-next-line require-yield
  const find = function* (): Work<CaptureBefore | undefined> {
    return last
  }
  return runNow(explainSafeOrBlunderWork(drill, last && find))
}

/** An evaluation for the user, with the moves that follow in SAN when they are known. */
function value(fen: string, cp: number, line?: string): PositionEval {
  const chess = new Chess(fen)
  const pv = line?.split(' ').map((san) => play(chess, san).lan)
  return { cp: cp || 0, ...(pv ? { best: pv[0], pv } : {}) }
}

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

function fenAfter(fen: string, san: string): string {
  const chess = legalPosition(fen)
  play(chess, san)
  return chess.fen()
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
    // The best move is good, and the game move is a blunder whose refutation
    // was not kept, as in an analysis from Lichess.
    evals: { before: value(fen, forUser(fen, GOOD), best), after: value(fen, forUser(fen, -900)) },
  }
}

/** Centipawns for the user in a position that is worth all the material that is won in it. */
const GOOD = 900

/** Turns centipawns for the user into centipawns for White, who may be the opponent. */
function forUser(fen: string, cp: number): number {
  return fen.includes(' w ') ? cp : -cp
}

/** The text after finding the best move, and the explanation of a wrong attempt (the game move by default). */
function explain(fen: string, played: string, best: string, attempt = played, last?: CaptureBefore) {
  const explainer = findBetterMoveExplainer(betterMove(fen, played, best), () => last)
  return {
    right: explainer.explain(uci(fen, best), true).text,
    wrong: explainer.explain(uci(fen, attempt), false, {
      attempt: value(fen, forUser(fen, -900)),
      best: value(fen, forUser(fen, GOOD)),
    }),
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
    {
      right: 'Qg8+ forces checkmate on the next move.',
      wrong: 'Qg8+ forces checkmate on the next move.',
    },
  )

  both(
    'does not say so when one answer escapes',
    // The bishop can take the queen, and then the rook still guards f7.
    { fen: '5r1k/6pb/7N/8/8/1Q6/6PP/6K1 w - - 0 1', played: 'h3', best: 'Qg8+' },
    { right: 'The engine prefers Qg8+ to your game move h3.' },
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
    { right: 'The engine prefers Bd5 to your game move h3.' },
  )
  both(
    'does not call a piece safe because its loss was not proven',
    // After Nf6 the queen still takes the rook, and Black then wins a knight elsewhere.
    { fen: 'rn1qkbnr/2p1pp2/pp6/3N2pQ/1P5P/4P1P1/P1PP1P2/R1B1KbN1 b Qkq - 0 8', played: 'a5', best: 'Nf6' },
    { right: 'The engine prefers Nf6 to your game move a5.' },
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
    { right: 'The engine prefers Rd1 to your game move h3.' },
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
    { right: 'The engine prefers Rb2 to your game move Ra7.' },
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
    expect(explainer.explain('a1a5', true, { attempt: value(position, 1500, 'Rxa5 Kf7'), best: value(position, GOOD) }).text).toBe(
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
      'Qxd5 takes back on d5.',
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
    'no fork by the opponent that the engine did not name',
    { fen: '6k1/8/8/8/3n4/8/6PP/R3K3 w - - 0 1', played: 'h3', best: 'Kd2' },
    { wrong: '', reply: '' },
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
    expect(explainSpotThreat(drill, 'b5c4').text).toBe('bxc4 takes your bishop with a pawn.')
  })
  it('says that it is mate', () => {
    expect(threat('4r1k1/5ppp/8/8/8/8/R4PPP/6K1 b - - 0 1', 'Re1#')).toBe('Re1 is checkmate.')
  })
  it('only says what is taken, because no engine has looked at it', () => {
    expect(threat('r5k1/5ppp/8/8/N7/8/6B1/6K1 b - - 0 1', 'Rxa4')).toBe('Rxa4 takes your knight, and nothing can take back.')
    expect(threat('r5k1/5ppp/8/3b4/B7/1P6/6P1/6K1 b - - 0 1', 'Rxa4')).toBe('Rxa4 takes your bishop.')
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
    evals: { before: value(fen, 0), after: value(fen, forUser(fen, refutation ? -900 : 0)) },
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

/** What is said about a wrong attempt when the engine expects these moves after it. */
function attempted(fen: string, attempt: string, cp: number, line?: string, extra: PositionEval = {}, best?: string) {
  const other = [best, ...new Chess(fen).moves()].filter((san) => san !== undefined && san !== attempt) as string[]
  const drill = { ...betterMove(fen, other[1], other[0]), evals: undefined }
  const chess = legalPosition(fen)
  const lan = play(chess, attempt).lan
  return findBetterMoveExplainer(drill).explain(lan, false, {
    attempt: { ...value(chess.fen(), forUser(fen, cp), line), ...extra },
    best: value(fen, 0),
  })
}

describe('the reply is the one the engine expects', () => {
  const hung = 'kn6/8/8/2p5/8/8/2N5/K7 w - - 0 1'

  it('names it when the material is still lost at the end of the line', () => {
    expect(attempted(hung, 'Nd4', -300, 'cxd4 Kb2 Nc6')).toEqual({
      text: 'After Nd4, cxd4 wins your knight for free.',
      replyUci: 'c5d4',
    })
  })
  it('names no capture when the engine has something better', () => {
    expect(attempted(hung, 'Nd4', -300, 'Kb7')).toEqual({ text: '' })
  })
  it('names no capture that is answered by a quiet move', () => {
    // At the end the knight on a5 is taken in return.
    expect(attempted(hung, 'Nd4', -900, 'cxd4 Kb2 Nc6 Kb3 Na5+ Ka4 d3 Kxa5')).toEqual({ text: '' })
  })
  it('lets a pawn come back only when the evaluation speaks for the whole loss', () => {
    const line = 'cxd4 Kb2 d3 Kc3 d2 Kxd2'
    expect(attempted(hung, 'Nd4', -300, line).replyUci).toBe('c5d4')
    expect(attempted(hung, 'Nd4', -150, line)).toEqual({ text: '' })
  })
  it('says nothing when the engine sees no harm in the move', () => {
    expect(attempted(hung, 'Nd4', -40, 'cxd4')).toEqual({ text: '' })
    expect(attempted(hung, 'Nd4', 0, 'cxd4', { cp: undefined, mate: 9 })).toEqual({ text: '' })
  })
  it('names no loss that the evaluation does not know of', () => {
    // The user is a rook up here, so losing the knight does not explain +10.
    const fen = 'kn6/8/8/2p5/8/8/2N5/K6R w - - 0 1'
    expect(attempted(fen, 'Nd4', -300, 'cxd4 Rh2').replyUci).toBe('c5d4')
    const drill = { ...betterMove(fen, 'Nd4', 'Ne3') }
    const evals = { before: { cp: 2000 }, after: value(fenAfter(fen, 'Nd4'), 1000, 'cxd4 Rh2') }
    expect(findBetterMoveExplainer({ ...drill, evals }).explain('c2d4', false).replyUci).toBeUndefined()
  })
  it('says nothing went wrong in a bad position that did not get worse', () => {
    const drill = betterMove(hung, 'Nd4', 'Ne3')
    const after = value(fenAfter(hung, 'Nd4'), -630, 'cxd4 Kb2 Nc6')
    const explained = (cp: number) =>
      findBetterMoveExplainer({ ...drill, evals: { before: { cp }, after } }).explain('c2d4', false).replyUci
    expect(explained(-600)).toBeUndefined()
    expect(explained(-300)).toBe('c5d4')
  })
  it('says nothing about material without any evaluation', () => {
    const drill = { ...betterMove(hung, 'Nd4', 'Ne3'), evals: undefined }
    expect(findBetterMoveExplainer(drill).explain('c2d4', false)).toEqual({ text: '' })
  })
  it('without a line needs an evaluation that fits the loss', () => {
    expect(attempted(hung, 'Nd4', -200).replyUci).toBe('c5d4')
    expect(attempted(hung, 'Nd4', -150)).toEqual({ text: '' })
  })
  it('says when a longer mate was found, and not what is lost on the way', () => {
    expect(attempted(hung, 'Nd4', 0, 'cxd4', { cp: undefined, mate: -5 })).toEqual({
      text: 'After Nd4, cxd4 leads to a forced checkmate.',
      replyUci: 'c5d4',
    })
  })
  it('names a fork at the end of which material is lost', () => {
    const fen = '6k1/8/8/8/3n4/8/6PP/R3K3 w - - 0 1'
    expect(attempted(fen, 'h3', -500, 'Nc2+ Kd2 Nxa1', {}, 'Kd2').text).toBe(
      'After h3, Nc2+ attacks your king and your rook at once.',
    )
    expect(attempted(fen, 'h3', -500, 'Nc2+ Kd2 Nb4', {}, 'Kd2').text).toBe('')
  })
  it('does not count a capture that leaves the user stalemated', () => {
    expect(attempted('2q4k/8/8/8/8/8/8/K3N3 w - - 0 1', 'Nc2', -900)).toEqual({ text: '' })
  })
  it('makes no claim when the captures are too many to go through', () => {
    // Qxc1 may win a bishop, but the search ends before that is certain.
    const fen = 'rbn1k1B1/pp1b4/n7/1Pq1pp1p/3PP3/P4P1P/RB2K3/1N4NR w q - 1 26'
    expect(attempted(fen, 'Bc1', -900)).toEqual({ text: '' })
  })
})

describe('the game move is only blamed for what the found move avoids', () => {
  const fen = '2r3k1/5ppp/8/8/2B5/8/1P3PPP/6K1 w - - 0 1'
  const found = (san: string) =>
    findBetterMoveExplainer(betterMove(fen, 'h3', 'Bb3')).explain(uci(fen, san), true, {
      attempt: value(fen, 0),
      best: value(fen, 0),
    }).text

  it('blames it when the found move saves the piece', () => {
    expect(found('b3')).toBe(
      'Your game move h3 does not save your bishop on c4: Rxc4 wins it for free. b3 protects the bishop on c4.',
    )
  })
  it('does not when the piece can still be taken', () => {
    expect(found('g3')).not.toContain('game move')
  })
  it('does not when a check only puts the loss off', () => {
    const checking = '2r3k1/5pp1/8/6N1/2B5/3B4/5PPP/6K1 w - - 0 1'
    const text = findBetterMoveExplainer(betterMove(checking, 'h3', 'Bb3')).explain('d3h7', true, {
      attempt: value(checking, 0),
      best: value(checking, 0),
    }).text
    expect(text).not.toContain('game move')
  })
  it('does not when a check only puts a fork off', () => {
    const forked = '6k1/8/8/1B6/3n4/8/6PP/R3K3 w - - 0 1'
    const drill = betterMove(forked, 'h3', 'Kd2')
    const evals = { before: value(forked, GOOD), after: value(fenAfter(forked, 'h3'), -300, 'Nc2+ Kd2 Nxa1') }
    const blamed = (san: string) =>
      findBetterMoveExplainer({ ...drill, evals }).explain(uci(forked, san), true, {
        attempt: value(forked, 0),
        best: value(forked, 0),
      }).text
    expect(blamed('Kf2')).toContain('After your game move h3, Nc2+ attacks your king and your rook at once.')
    expect(blamed('Bc4+')).not.toContain('game move')
  })
  it('does not blame it for a mate that the found move allows too', () => {
    const mated = '4r1k1/5ppp/8/8/8/8/R4PPP/6K1 w - - 0 1'
    const explainer = findBetterMoveExplainer(betterMove(mated, 'Ra7', 'h3'))
    const text = explainer.explain('a2b2', true, { attempt: value(mated, 0), best: value(mated, 0) }).text
    expect(text).not.toContain('game move')
  })
})

/** What is said about the best move when the engine expects these moves, which start with it. */
function praised(fen: string, played: string, line: string, cp = GOOD, game = -300): string {
  const best = line.split(' ')[0]
  const drill = betterMove(fen, played, best)
  const after = value(fen, forUser(fen, game))
  return findBetterMoveExplainer({ ...drill, evals: { before: value(fen, forUser(fen, cp), line), after } }).explain(drill.bestUci, true).text
}

describe('the best move and the line after it', () => {
  it('says "wins" only when the line agrees, and otherwise what is taken', () => {
    const fen = '6k1/5pp1/7p/3b4/8/8/5PPP/3Q2K1 w - - 0 1'
    expect(praised(fen, 'h3', 'Qxd5 Kh8')).toBe('Qxd5 wins a bishop for free.')
    const drill = betterMove(fen, 'h3', 'Qxd5')
    const silent = { ...drill, evals: { before: { cp: GOOD }, after: { cp: 0 } } }
    expect(findBetterMoveExplainer(silent).explain(drill.bestUci, true).text).toBe(
      'Qxd5 takes a bishop, and nothing can take back.',
    )
  })
  it('keeps the word when a pawn comes back and the evaluation speaks for the whole gain', () => {
    const fen = '5bk1/5pp1/7p/3b4/8/8/1P3PPP/3Q2K1 w - - 0 1'
    const line = 'Qxd5 Bd6 h3 Be5 g3 Bxb2'
    expect(praised(fen, 'h3', line)).toBe('Qxd5 wins a bishop for free.')
    expect(praised(fen, 'h3', line, GOOD, GOOD - 100)).toBe('Qxd5 takes a bishop, and nothing can take back.')
  })
  it('puts a danger that was ended before a new threat', () => {
    // The knight leaves the pawn's square and attacks the queen from the new one.
    const fen = '3q2k1/5ppp/8/1p6/N7/8/5PPP/6K1 w - - 0 1'
    expect(praised(fen, 'Nc3', 'Nc5 Qe7 Nd3')).toBe('Nc5 gets the knight out of danger.')
  })
  it('does not call a piece out of danger that the line shows is caught', () => {
    const fen = '2r3k1/p4ppp/8/8/2B5/8/1P3PPP/6K1 w - - 0 1'
    expect(praised(fen, 'g3', 'Bb3 a5 h3 a4 h4 axb3')).not.toContain('out of danger')
    expect(praised(fen, 'g3', 'Bb3 a5 h3 a4 Ba2')).toContain('Bb3 gets the bishop out of danger.')
  })
  it('does not trust a line that the evaluation speaks against', () => {
    const fen = '6k1/5pp1/7p/3b4/8/8/5PPP/3Q2K1 w - - 0 1'
    expect(praised(fen, 'h3', 'Qxd5 Kh8', 300)).toBe('Qxd5 takes a bishop, and nothing can take back.')
    const attacked = '2r3k1/p4ppp/8/8/2B5/8/1P3PPP/6K1 w - - 0 1'
    expect(praised(attacked, 'g3', 'Bb3 a5 h3 a4 Ba2', -700, -900)).toContain('Bb3 moves the bishop that was attacked.')
  })
  it('claims less about it when there is no line', () => {
    const fen = '2r3k1/p4ppp/8/8/2B5/8/1P3PPP/6K1 w - - 0 1'
    const drill = betterMove(fen, 'g3', 'Bb3')
    const silent = { ...drill, evals: { before: { cp: 0 }, after: { cp: -300 } } }
    expect(findBetterMoveExplainer(silent).explain(drill.bestUci, true).text).toContain(
      'Bb3 moves the bishop that was attacked.',
    )
    // A capture says more by itself.
    const pawn = '2r3k1/p4ppp/8/1p6/2B5/8/1P3PPP/6K1 w - - 0 1'
    const taking = { ...betterMove(pawn, 'g3', 'Bxb5'), evals: silent.evals }
    expect(findBetterMoveExplainer(taking).explain('c4b5', true).text).not.toContain('moves the')
  })
  it('names no threat while the opponent takes something first', () => {
    expect(praised('6k1/5ppp/8/1p6/N7/8/5PPP/5RK1 w - - 0 1', 'h3', 'Rd1')).not.toContain('threatens')
    // Here no capture is there yet, but the line loses the knight.
    const later = '6k1/5ppb/7p/8/8/N7/5PPP/5RK1 w - - 0 1'
    expect(praised(later, 'h3', 'Rd1 Be4 Nc2 Bxc2')).not.toContain('threatens')
    expect(praised(later, 'h3', 'Rd1 Bf5 h3')).toBe('Rd1 threatens Rd8, which would be checkmate.')
  })
  it('leads with a forced mate, whatever else the game move lost', () => {
    expect(praised('5r1k/6pp/7N/p7/8/1Q6/6PP/6K1 w - - 0 1', 'Qb4', 'Qg8+ Rxg8 Nf7#')).toBe(
      'Qg8+ forces checkmate on the next move.',
    )
  })
  it('says that an attacked piece without a safe square is won', () => {
    const trapped = '6k1/5ppp/8/P7/n2P4/8/1P3PPP/1NB3K1 w - - 0 1'
    expect(praised(trapped, 'h3', 'b3 Nb6 axb6')).toBe('b3 wins the knight on a4: it has no safe square.')
    // Without the knight on b1 it gets away to c3.
    const free = '6k1/5ppp/8/P7/n2P4/8/1P3PPP/2B3K1 w - - 0 1'
    expect(praised(free, 'h3', 'b3 Nc3')).toBe('b3 attacks the knight on a4.')
    // One proof is not enough: the line may be a bad one, and the board does not show quiet answers.
    expect(praised(free, 'h3', 'b3 h6 bxa4')).toBe('b3 attacks the knight on a4.')
    expect(praised(trapped, 'h3', 'b3 Nb6 g3 Nd7')).toBe('b3 attacks the knight on a4.')
  })
  it('takes the line as proof of a fork that one answer could have softened', () => {
    const fen = '6k1/5ppp/2N5/8/2b3b1/8/5PPP/6K1 w - - 0 1'
    expect(praised(fen, 'h4', 'Ne5 h6 Nxg4')).toBe('Ne5 attacks two bishops at once.')
  })
  it('names no fork by a piece that is simply taken, whatever the line says', () => {
    const fen = 'rb2k3/8/8/3N4/8/8/7P/4K3 w q - 0 1'
    expect(praised(fen, 'Ne3', 'Nc7+ Kd7 Nxa8')).not.toContain('at once')
  })
  it('says nothing about a move after which the engine sees a mate against the user', () => {
    const fen = '6k1/5pp1/7p/3b4/8/8/5PPP/3Q2K1 w - - 0 1'
    const text = findBetterMoveExplainer(betterMove(fen, 'h3', 'Qd4')).explain('d1d5', true, {
      attempt: { mate: -4 },
      best: value(fen, 0),
    }).text
    expect(text).not.toContain('Qxd5')
  })
})

describe('safe moves that take something', () => {
  const safe = (fen: string, san: string, line?: string, last?: CaptureBefore, cp = GOOD) => {
    const after = legalPosition(fen)
    const move = play(after, san)
    const drill: SafeOrBlunderDrill = {
      kind: 'safe-or-blunder',
      id: 'safe-or-blunder:g:0',
      gameId: 'g',
      ply: 0,
      orientation: 'white',
      labels: [],
      fen,
      candidateUci: move.lan,
      candidateSan: san,
      isBlunder: false,
      evals: { before: value(fen, 0), after: value(after.fen(), cp, line) },
    }
    return explainSafeOrBlunder(drill, last).text
  }
  const exchange = '6k1/2p5/3r4/8/4N3/8/5PPP/6K1 w - - 0 1'

  it('says what such a move wins, and not that it is an even trade', () => {
    expect(safe(exchange, 'Nxd6', 'cxd6 h3')).toBe('Nxd6 wins a rook for a knight.')
  })
  it('does not when the evaluation says that something is wrong with it', () => {
    expect(safe(exchange, 'Nxd6', 'cxd6 h3', undefined, -300)).not.toContain('wins')
  })
  it('calls taking back just that', () => {
    expect(safe(exchange, 'Nxd6', 'cxd6 h3', { to: 'd6', lost: 'r' })).toBe('Nxd6 takes back on d6.')
  })
  it('says nothing when the line loses something', () => {
    expect(safe('6k1/5ppb/7p/8/8/N7/5PPP/5RK1 w - - 0 1', 'Rd1', 'Be4 Nc2 Bxc2')).toBe('')
    const trade = 'k7/8/4p3/3b4/8/7N/6B1/K7 w - - 0 1'
    expect(safe(trade, 'Bxd5+', 'exd5 Kb2')).toBe('Bxd5+ is an even trade at worst.')
    // The knight is left hanging: more than an even trade.
    expect(safe('k7/8/4p3/3b3p/8/7N/6B1/K6R w - - 0 1', 'Bxd5+', 'Kb8 Bxe6')).toBe('')
    expect(safe(trade, 'Bxd5+', 'exd5 Kb2 d4 Ng1 d3 Nh3 d2 Nf4 d1=Q')).toBe('')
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
      prepared.prepare()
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
