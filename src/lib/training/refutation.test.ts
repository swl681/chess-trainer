// @vitest-environment node
import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import type { MistakeLabel, PositionEval } from '../analysis/types'
import { flag, play } from '../classify/testHelpers'
import { runNow } from '../slices'
import { scandinavian } from './drillFixtures'
import { buildDrills } from './drills'
import { findRefutation } from './refutation'

function flipRanks(text: string): string {
  return text.replace(/([a-h])([1-8])/g, (_, file, rank) => `${file}${9 - Number(rank)}`)
}

/** The same position with the colours swapped and the board turned around. No castling, no en passant. */
function mirror(fen: string): string {
  const [pieces, turn] = fen.split(' ')
  const swapped = pieces.replace(/[a-z]/gi, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  )
  return `${swapped.split('/').reverse().join('/')} ${turn === 'w' ? 'b' : 'w'} - - 0 1`
}

interface Case {
  fen: string
  move: string
  /** The user's evaluation before the move, in centipawns for the user. Default 0. */
  before?: number
  /** The same after it. Absent: nothing was stored. */
  after?: number
  /** Moves until the opponent mates, in place of `after`. */
  mated?: number
  /** The engine's line after the move, in SAN. */
  line?: string
  labels?: MistakeLabel[]
}

/** The reply that is named, in UCI, seen from a user with White. */
function refutation(test: Case, user: 'white' | 'black'): string | undefined {
  const turn = (text: string) => (user === 'white' ? text : flipRanks(text))
  const sign = user === 'white' ? 1 : -1
  const fen = user === 'white' ? test.fen : mirror(test.fen)
  const mistake = flag(fen, turn(test.move), undefined, { evalBefore: { cp: sign * (test.before ?? 0) } })
  let stored: PositionEval | undefined
  if (test.after !== undefined) stored = { cp: sign * test.after }
  if (test.mated !== undefined) stored = { mate: -sign * test.mated }
  if (stored && test.line) {
    const chess = new Chess(mistake.fenAfter)
    const pv = test.line.split(' ').map((san) => play(chess, turn(san)).lan)
    stored = { ...stored, best: pv[0], pv }
  }
  const found = runNow(
    findRefutation({ ...mistake, evalAfter: {}, labels: test.labels ?? ['hung-piece'] } as never, stored),
  )
  return found && turn(found)
}

/** Checks a case for both colours. */
function both(name: string, test: Case, expected: string | undefined) {
  it.each(['white', 'black'] as const)(`${name} (%s)`, (user) => {
    expect(refutation(test, user)).toBe(expected)
  })
}

// Nf3 takes the guard from the bishop on c4, and the rook on c8 can take it. Level material before.
const HUNG = '2r3k1/5ppp/4p3/8/2B5/8/3N1PPP/6K1 w - - 0 1'

describe('with the line of the engine', () => {
  both('names the capture that is the reply of the engine', { fen: HUNG, move: 'Nf3', after: -300, line: 'Rxc4 h3 h6' }, 'c8c4')
  both(
    'names no capture that the engine avoids because it loses',
    // The user is still ahead, and the best reply is a quiet move.
    { fen: HUNG, move: 'Nf3', before: 570, after: 80, line: 'g6 h3 h6' },
    undefined,
  )
  both(
    'names no quiet reply that cannot be explained, even when the user stands worse',
    { fen: HUNG, move: 'Nf3', after: -150, line: 'g6 h3 h6' },
    undefined,
  )
  both(
    'keeps the capture when another reply is only slightly better',
    { fen: HUNG, move: 'Nf3', after: -230, line: 'g6 h3 h6' },
    'c8c4',
  )
  both(
    'does not when another reply is much better',
    { fen: HUNG, move: 'Nf3', after: -700, line: 'g6 h3 h6' },
    undefined,
  )
  both(
    'names no capture when most of an advantage is given away and the user is still ahead',
    { fen: HUNG, move: 'Nf3', before: 900, after: 300, line: 'Rxc4 h3 h6' },
    undefined,
  )
  both(
    'names it at a level evaluation only when the material is lost at the end of the line',
    { fen: '2r3k1/5ppp/8/8/2B5/8/PP1N1PPP/4B1K1 w - - 0 1', move: 'Nf3', before: 500, after: -20, line: 'Rxc4 h3 h6' },
    'c8c4',
  )
  both(
    'does not when it comes back',
    {
      fen: '2r3k1/5ppp/8/8/2B5/8/PP1N1PPP/4B1K1 w - - 0 1',
      move: 'Nf3',
      before: 500,
      after: -20,
      line: 'Rxc4 b3 h6 bxc4',
    },
    undefined,
  )
  both(
    'does not when the user is still ahead after the loss',
    { fen: '2r3k1/5ppp/8/8/2B5/8/PP1N1PPP/4B1K1 w - - 0 1', move: 'Nf3', before: 600, after: 200, line: 'Rxc4 h3 h6' },
    undefined,
  )
  both(
    'does not when the evaluation does not know of the whole loss',
    { fen: HUNG, move: 'Nf3', after: -80, line: 'Rxc4 h3 h6' },
    undefined,
  )
  both(
    'does not call a bad position that did not get worse a loss',
    { fen: '2r3k1/5ppp/8/8/2B5/8/PP1N1PPP/4B1K1 w - - 0 1', move: 'Nf3', before: -140, after: -150, line: 'Rxc4 b3 h6 bxc4' },
    undefined,
  )
  // The queen falls, but the user was so far ahead that the move does not lose.
  const stillAhead = { fen: 'r5rk/pp5p/2p1BP2/3R2Q1/4n3/2P3P1/PPb1P2P/2K3R1 w - - 0 1', move: 'Rdd1', before: 900, line: 'Nxg5 Bb3' }
  both('names no other capture when the user is still ahead', { ...stillAhead, after: 90 }, undefined)
  // One colour only: of two pieces that can take the queen, the order of the
  // moves decides, and on the mirrored board that is the engine's own choice.
  it('names it when the user is about level', () => {
    expect(refutation({ ...stillAhead, after: 50 }, 'white')).toBe('g8g5')
  })

  it('may take the same piece with another one than the engine', () => {
    // Both the rook and the bishop on a6 can take. The rook is the first that is looked at.
    const fen = '2r3k1/5ppp/b3p3/8/2B5/8/3N1PPP/6K1 w - - 0 1'
    expect(refutation({ fen, move: 'Nf3', after: -750, line: 'Bxc4 h3 h6' }, 'white')).toBe('c8c4')
  })
  both(
    'names no capture that allows mate',
    // The rook leaves the back rank, and Qd8 is mate.
    { fen: '2r3k1/5ppp/8/8/2B5/8/3N1PPP/3Q2K1 w - - 0 1', move: 'Nf3', before: 1300, after: 1000, line: 'g6 h3 h6' },
    undefined,
  )
  both(
    'names no fork after which the user is still ahead',
    { fen: '2r3k1/5ppp/8/8/2Bn4/8/3N1PPP/R3K3 w - - 0 1', move: 'Nb1', before: 800, after: 100, line: 'Nc2+ Kd2 Nxa1' },
    undefined,
  )
  both(
    'names a better reply that can be explained',
    { fen: '2r3k1/5ppp/8/8/2Bn4/8/3N1PPP/R3K3 w - - 0 1', move: 'Nb1', after: -900, line: 'Nc2+ Kd2 Nxa1' },
    'd4c2',
  )
  both(
    'names a longer mate, and not a capture next to it',
    { fen: HUNG, move: 'Nf3', mated: 4, line: 'g6 h3 h6', labels: ['allowed-mate', 'hung-piece'] },
    'g7g6',
  )
})

describe('a mate in one', () => {
  both(
    'is named whatever the engine said',
    { fen: '4r1k1/5ppp/8/8/8/8/R4PPP/6K1 w - - 0 1', move: 'Ra7', after: 0, line: 'g6', labels: ['allowed-mate'] },
    'e8e1',
  )
})

describe('without a line', () => {
  both('names a capture that is shown on the board', { fen: HUNG, move: 'Nf3', after: -300 }, 'c8c4')
  both('also without any evaluation', { fen: HUNG, move: 'Nf3' }, 'c8c4')
  both('takes one move of the engine for no line', { fen: HUNG, move: 'Nf3', after: -600, line: 'g6' }, 'c8c4')
  both('names nothing when the user is still ahead', { fen: HUNG, move: 'Nf3', before: 900, after: 300 }, undefined)
  both(
    'names nothing when the user is ahead even without the piece',
    { fen: '2r3k1/5ppp/8/8/2B5/8/PP1N1PPP/4B1K1 w - - 0 1', move: 'Nf3', before: 600, after: 250 },
    undefined,
  )
  both(
    'does not mind a pawn that could be taken as well',
    { fen: '1rr3k1/5ppp/4p3/8/2B5/8/1P1N1PPP/6K1 w - - 0 1', move: 'Nf3', after: -700 },
    'c8c4',
  )
  both(
    'names nothing when two pieces could be taken',
    { fen: '2r3k1/5ppp/8/3p4/2B1N3/8/3N1PPP/6K1 w - - 0 1', move: 'Nf3', after: -300 },
    undefined,
  )
  both(
    'names nothing that allows mate',
    // The rook leaves the back rank, and Qd8 is mate.
    { fen: '2r3k1/5ppp/8/8/2B5/8/3N1PPP/3Q2K1 w - - 0 1', move: 'Nf3', after: -300 },
    undefined,
  )
})

it('drops a practised drill whose reply was not true', () => {
  const { game, analysis, mistakes } = scandinavian()
  const id = 'safe-or-blunder:scandi01:20'
  const ids = (after: PositionEval) => {
    const evals = analysis.evals.map((evaluation, at) => (at === 21 ? after : evaluation))
    return buildDrills(game, { ...analysis, evals }, mistakes, new Set([id])).map((drill) => drill.id)
  }
  expect(ids(analysis.evals[21])).toContain(id)
  const kept = ids({ cp: 80, best: 'b8d7', pv: ['b8d7', 'e1c1'] })
  expect(kept).not.toContain(id)
  // The same move still teaches as a "find the better move" drill.
  expect(kept).toContain('find-better-move:scandi01:20')
})
