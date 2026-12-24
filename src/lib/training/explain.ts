/**
 * Says in plain words why a move is good or bad, for the feedback after a
 * drill is answered.
 *
 * Two kinds of evidence stand behind a sentence.
 *
 * 1. The board. Every claim is worked out with the rules of chess. The stored
 *    labels of a mistake are not read at all: they are patterns, and can be
 *    wrong or out of date.
 * 2. The engine. A search has nearly always been made already, by the analysis
 *    or by the judge. A reply is only named when it is the engine's own reply,
 *    and "wins" is only said when the material is still won at the end of the
 *    line the engine expects.
 *
 * Without the second, less is said: what a capture takes, which anyone can see
 * on the board, or nothing.
 *
 * What the words mean:
 *
 * - "is checkmate": the move is legal and gives checkmate.
 * - "forces checkmate on the next move": the move gives check, and every legal
 *   answer to it allows a mate in one.
 * - "leads to a forced checkmate": the engine found the mate.
 * - "wins a bishop": the move takes it, no series of captures, promotions and
 *   answers to check, on any square, gets the material back (`holdsGain`), not
 *   even one that starts with a quiet check, the other side has no mate in
 *   one, and the engine's line agrees. After a move of the user that took
 *   something itself, that is counted as well.
 * - "for free": in addition nothing can legally take on that square.
 * - "wins a rook for a knight": the capturing piece can be taken, and the
 *   difference between the two is kept.
 * - "attacks the king and the rook at once": the moved piece attacks both, any
 *   capture of it loses material, and it wins at least `MIN_MATERIAL`: by
 *   trying every answer, or at the end of the engine's line.
 *
 * The work is written as generators (`Work`), so that it can run in small
 * steps while the user is thinking.
 */
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js'
import type { PositionEval } from '../analysis/types'
import { forcedMateFor } from '../analysis/winChance'
import { MIN_MATERIAL } from '../classify'
import { PIECE_VALUE, afterPass, coords, opposite, pinLine, seeMove } from '../classify/board'
import { type Work, shared } from '../slices'
import { engineMove, legalMove } from './drills'
import type { DrillResult, FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill, Uci } from './types'

/** Why an answer was right or wrong. */
export interface Explanation {
  /** One or two short sentences. Empty when nothing certain can be said. */
  text: string
  /**
   * The opponent's reply that punishes the user's attempt, when the text names
   * it. Legal in the position after the attempt.
   */
  replyUci?: Uci
}

/** The opponent's move that led to the position of a drill, when it took something. */
export interface CaptureBefore {
  /** The square the opponent took on. */
  to: Square
  /** The piece the user lost there. */
  lost: PieceSymbol
}

/** Thrown when a claim needs more than `MAX_NODES` positions. */
class TooDeep extends Error {}

/**
 * The most positions looked at for one claim. A claim that needs more is not
 * made. In 28 real games 80 gave every sentence that 400 did.
 */
const MAX_NODES = 150

/** How many moves of an engine line are played out. */
const LINE_MOVES = 10

/** Centipawns the user's position must drop by for each pawn a reply is said to win. */
const DROP_PER_PAWN = 60

/** Centipawns the position must drop by before anything is said to go wrong. */
const MIN_DROP = 50

/**
 * How far the evaluation may lie from the material on the board, in
 * centipawns, before the material is taken to be won or lost in name only: a
 * piece that is about to be lost again, or good play in return for it.
 */
const COMPENSATION = 200

/** Evaluations beyond this many centipawns are treated as this many. */
const MAX_CP = 2000

const NAMES: Record<PieceSymbol, string> = {
  k: 'king',
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
  p: 'pawn',
}

function uciOf(move: Move): Uci {
  return move.from + move.to + (move.promotion ?? '')
}

/** The notation without the mark for mate, for "Rd8 is checkmate". */
function plain(move: Move): string {
  return move.san.replace('#', '')
}

/** What a move adds to the mover's material, in pawns. */
function gainOf(move: Move): number {
  const taken = move.captured ? PIECE_VALUE[move.captured] : 0
  return taken + (move.promotion ? PIECE_VALUE[move.promotion] - PIECE_VALUE.p : 0)
}

/** The square of the piece a capture takes. Not the target square for en passant. */
function victimSquare(move: Move): Square {
  return move.isEnPassant() ? (`${move.to[0]}${move.from[1]}` as Square) : move.to
}

/** The square a move in SAN goes to. Undefined for castling. */
function targetOf(san: string): Square | undefined {
  return san.match(/([a-h][1-8])(?:=[QRBN])?[+#]?$/)?.[1] as Square | undefined
}

/**
 * What a legal move in SAN adds to the mover's material. Read from the text
 * and the board: chess.js needs about 20 times as long to list full moves as
 * to list their SAN, and a claim can take hundreds of positions.
 */
function gainOfSan(chess: Chess, san: string): number {
  const target = targetOf(san)
  // Nothing stands on the target square of an en passant capture.
  const taken = san.includes('x') && target ? PIECE_VALUE[chess.get(target)?.type ?? 'p'] : 0
  const promoted = san.match(/=([QRBN])/)?.[1].toLowerCase() as PieceSymbol | undefined
  return taken + (promoted ? PIECE_VALUE[promoted] - PIECE_VALUE.p : 0)
}

/** The legal moves whose SAN passes the test, in full. */
function* movesWhere(chess: Chess, test: (san: string) => boolean): Work<Move[]> {
  const found: Move[] = []
  for (const san of chess.moves().filter(test)) {
    found.push(chess.move(san))
    chess.undo()
    yield
  }
  return found
}

function captures(chess: Chess): Work<Move[]> {
  return movesWhere(chess, (san) => san.includes('x'))
}

function mates(chess: Chess): Work<Move[]> {
  return movesWhere(chess, (san) => san.endsWith('#'))
}

function hasMate(chess: Chess): boolean {
  return chess.moves().some((san) => san.endsWith('#'))
}

/**
 * Whether the side to move can get its material count to `goal` or more by
 * captures, promotions and answers to check, `score` being the count now. It
 * may stop capturing at any time unless it is in check. With `checks` it may
 * also start with a quiet check, which leaves the other side no time to stop.
 * Throws when `budget.nodes` runs out.
 */
function* reaches(
  chess: Chess,
  score: number,
  goal: number,
  budget: { nodes: number },
  checks = false,
): Work<boolean> {
  budget.nodes -= 1
  if (budget.nodes < 0) throw new TooDeep()
  yield
  const check = chess.isCheck()
  if (!check && score >= goal) return true
  const steps = chess
    .moves()
    .map((san) => ({ san, gain: gainOfSan(chess, san) }))
    .filter(({ san, gain }) => check || gain > 0 || (checks && san.endsWith('+')))
    .sort((a, b) => b.gain - a.gain)
  for (const { san, gain } of steps) {
    if (san.endsWith('#')) return true
    // Without a check the other side can just stop here, and the goal is missed.
    if (score + gain < goal && !san.endsWith('+')) continue
    chess.move(san)
    const refuted = yield* reaches(chess, -score - gain, 1 - goal, budget)
    chess.undo()
    if (!refuted) return true
  }
  return false
}

/**
 * `reaches` within the budget, or undefined when that is not enough to tell.
 * Works on a copy, so the position is not changed.
 */
function* canReach(position: Chess, score: number, goal: number, checks = false): Work<boolean | undefined> {
  try {
    return yield* reaches(new Chess(position.fen()), score, goal, { nodes: MAX_NODES }, checks)
  } catch (error) {
    if (error instanceof TooDeep) return undefined
    throw error
  }
}

/**
 * Whether the side that has just moved stays `least` pawns or more ahead of
 * where it was, `gained` being what it has won so far.
 */
function* holdsGain(chess: Chess, gained: number, least: number): Work<boolean> {
  const replies = chess.moves()
  // Without a legal move it is mate, or else stalemate.
  if (replies.length === 0) return chess.isCheck()
  if (chess.isInsufficientMaterial() || replies.some((san) => san.endsWith('#'))) return false
  return (yield* canReach(chess, -gained, 1 - least, true)) === false
}

/** Whether playing the move wins at least `least` pawns that cannot be won back. */
function* wins(move: Move, least: number): Work<boolean> {
  return gainOf(move) >= least && (yield* holdsGain(new Chess(move.after), gainOf(move), least))
}

/** What the engine said about the position after a move. */
interface Evidence {
  /** The evaluation of that position, or of the one before it when the move was the best one. */
  value: PositionEval
  /** The side to move in the position that `value` is for. */
  toMove: Color
  /** The moves the engine expects next. Absent when they were not kept. */
  line?: readonly Uci[]
}

/** The evidence from an evaluation of the position after a move. */
function afterMove(move: Move, value: PositionEval | undefined): Evidence | undefined {
  if (!value || (value.cp === undefined && value.mate === undefined)) return undefined
  return { value, toMove: opposite(move.color), line: value.pv ?? (value.best === undefined ? undefined : [value.best]) }
}

/** The evidence for the best move, from an evaluation of the position before it. */
function forBest(before: Chess, value: PositionEval | undefined, best: Move): Evidence | undefined {
  if (!value || (value.cp === undefined && value.mate === undefined)) return undefined
  const first = value.pv && engineMove(before, value.pv[0])
  return { value, toMove: best.color, line: first?.lan === best.lan ? value.pv?.slice(1) : undefined }
}

/** The evaluation in centipawns for one side, a mate counting as the most there is. */
function cpFor(value: PositionEval, side: Color, toMove: Color): number {
  const mating = forcedMateFor(value, toMove)
  if (mating) return mating === side ? MAX_CP : -MAX_CP
  const cp = Math.max(-MAX_CP, Math.min(MAX_CP, value.cp ?? 0))
  return side === 'w' ? cp : -cp
}

/** The material of one side less that of the other, in pawns. */
function balanceFor(position: Chess, side: Color): number {
  return position
    .board()
    .flat()
    .reduce((sum, cell) => sum + (cell ? PIECE_VALUE[cell.type] * (cell.color === side ? 1 : -1) : 0), 0)
}

/** Whether the evaluation is no worse for a side than having `pawns` more than the other lets expect. */
function worthAtLeast({ value, toMove }: Evidence, side: Color, pawns: number): boolean {
  return cpFor(value, side, toMove) >= Math.min(MAX_CP, 100 * pawns) - COMPENSATION
}

/**
 * Whether one side still has `least` pawns more than before a move, after the
 * line the engine expects and the captures left at its end.
 *
 * @param gained What `side` has won with the move, negative for a loss.
 */
function* lineKeeps(fen: string, line: readonly Uci[], side: Color, gained: number, least: number): Work<boolean> {
  const chess = new Chess(fen)
  let score = gained
  for (const uci of line.slice(0, LINE_MOVES)) {
    const move = engineMove(chess, uci)
    if (!move) break
    chess.move(move)
    score += move.color === side ? gainOf(move) : -gainOf(move)
    if (move.san.endsWith('#')) return move.color === side
    yield
  }
  return chess.turn() === side
    ? (yield* canReach(chess, score, least)) === true
    : (yield* canReach(chess, -score, 1 - least)) === false
}

/** Whether the engine expects a forced mate against the side that has just moved. */
function losesToMate(evidence: Evidence | undefined, move: Move): boolean {
  if (!evidence) return false
  return forcedMateFor(evidence.value, evidence.toMove) === opposite(move.color)
}

/**
 * Whether the user has lost nothing after a move: the opponent has no captures
 * that win anything, and the engine does not expect a loss either.
 */
function* losesNothing(move: Move, evidence: Evidence | undefined): Work<boolean> {
  if (losesToMate(evidence, move)) return false
  const after = new Chess(move.after)
  if (hasMate(after) || (yield* canReach(after, -gainOf(move), 1, true)) !== false) return false
  return !evidence?.line || (yield* lineKeeps(move.after, evidence.line, move.color, gainOf(move), 0))
}

/** A capture that was shown to win material, in words. */
interface CaptureClaim {
  move: Move
  /** The piece taken. */
  victim: PieceSymbol
  square: Square
  /** The least it wins, in pawns. */
  worth: number
  /** What follows "wins your bishop" or "wins it", for example " for free". */
  terms: string
}

const FREE = ' for free'
const HELD = ', and taking back does not help'

/** Whether the piece that has just captured can be taken. */
function* canBeTaken(move: Move): Work<boolean> {
  return (yield* captures(new Chess(move.after))).some((reply) => reply.to === move.to)
}

/** Checks that a capture wins the piece it takes, or wins it for a smaller one. */
function* captureClaim(move: Move): Work<CaptureClaim | undefined> {
  if (!move.captured) return undefined
  const victim = move.captured
  const value = PIECE_VALUE[victim]
  const claim = { move, victim, square: victimSquare(move) }
  const recaptures = yield* canBeTaken(move)
  if (yield* wins(move, value)) return { ...claim, worth: value, terms: recaptures ? HELD : FREE }
  const difference = value - PIECE_VALUE[move.piece]
  if (recaptures && move.piece !== 'k' && difference >= MIN_MATERIAL && (yield* wins(move, difference))) {
    return { ...claim, worth: difference, terms: ` for a ${NAMES[move.piece]}` }
  }
  return undefined
}

/**
 * The captures of the side to move that were shown to win a piece (not a
 * pawn), the best first. A capture without a recapture comes before another of
 * the same worth.
 */
function* pieceWins(position: Chess): Work<CaptureClaim[]> {
  const claims: CaptureClaim[] = []
  for (const move of yield* captures(position)) {
    if (move.captured === 'p' || (move.promotion && move.promotion !== 'q')) continue
    const claim = yield* captureClaim(move)
    if (claim) claims.push(claim)
  }
  return claims.sort((a, b) => b.worth - a.worth || Number(b.terms === FREE) - Number(a.terms === FREE))
}

/**
 * What a capture takes, as anyone can see on the board: ", and nothing can
 * take back", " with a pawn" or nothing to add.
 */
function* plainTerms(move: Move): Work<string> {
  if (!(yield* canBeTaken(move))) return ', and nothing can take back'
  const smaller = PIECE_VALUE[move.piece] < PIECE_VALUE[move.captured ?? 'p'] && move.piece !== 'k'
  return smaller ? ` with a ${NAMES[move.piece]}` : ''
}

/** Whether the move gives check and mate follows on the next move, whatever the answer. */
function* forcesMate(move: Move): Work<boolean> {
  if (!move.san.endsWith('+')) return false
  const after = new Chess(move.after)
  for (const reply of after.moves()) {
    yield
    after.move(reply)
    const mated = hasMate(after)
    after.undo()
    if (!mated) return false
  }
  return true
}

/** Whether the piece that has just moved to a square can only be taken at a loss, or not at all. */
function* standsSafely(after: Chess, square: Square): Work<boolean> {
  for (const reply of yield* captures(after)) {
    if (victimSquare(reply) === square && seeMove(after, reply) >= 0) return false
    yield
  }
  return true
}

/** A piece attacked by a fork. */
interface Target {
  square: Square
  type: PieceSymbol
}

/**
 * Whether a piece like the one that moves could attack two pieces from its new
 * square, whatever stands in between. A quick test that rules out most moves.
 */
function mayFork(chess: Chess, san: string): boolean {
  const target = targetOf(san)
  if (!target) return false
  const type = (san.match(/=([QRBN])/)?.[1] ?? san.match(/^[KQRBN]/)?.[0] ?? 'p').toLowerCase()
  const enemy = opposite(chess.turn())
  const forward = enemy === 'b' ? 1 : -1
  const [file, rank] = coords(target)
  const hits = chess.board().flatMap((row) =>
    row.filter((cell) => {
      if (!cell || cell.color !== enemy || cell.type === 'p') return false
      const [toFile, toRank] = coords(cell.square)
      const across = Math.abs(toFile - file)
      const up = Math.abs(toRank - rank)
      if (type === 'n') return across * up === 2
      if (type === 'p') return across === 1 && toRank - rank === forward
      if (type === 'k') return Math.max(across, up) === 1
      return (type !== 'r' && across === up) || (type !== 'b' && (across === 0 || up === 0))
    }),
  )
  return hits.length >= 2
}

/**
 * The two best targets of a fork made by the move, once it is shown to win
 * material: at the end of the engine's line, or else whatever the answer is.
 */
function* forkTargets(move: Move, line: readonly Uci[] | undefined): Work<[Target, Target] | undefined> {
  const after = new Chess(move.after)
  const enemy = opposite(move.color)
  const forker = after.get(move.to)
  if (!forker) return undefined
  const rank = (type: PieceSymbol) => (type === 'k' ? 100 : PIECE_VALUE[type])
  const targets: Target[] = after
    .board()
    .flat()
    .flatMap((cell) => {
      if (!cell || cell.color !== enemy || cell.type === 'p') return []
      if (!after.attackers(cell.square, move.color).includes(move.to)) return []
      const worthTaking =
        cell.type === 'k' ||
        PIECE_VALUE[cell.type] >= PIECE_VALUE[forker.type] + MIN_MATERIAL ||
        after.attackers(cell.square, enemy).length === 0
      return worthTaking ? [{ square: cell.square, type: cell.type }] : []
    })
    .sort((a, b) => rank(b.type) - rank(a.type))
  if (targets.length < 2 || !(yield* standsSafely(after, move.to))) return undefined
  const won = line
    ? yield* lineKeeps(move.after, line, move.color, gainOf(move), MIN_MATERIAL)
    : yield* winsAnyway(move, MIN_MATERIAL, (next) => next.from === move.to)
  return won ? [targets[0], targets[1]] : undefined
}

/** Whether the mover can win `least` pawns with a capture after every answer to the move. */
function* winsAnyway(move: Move, least: number, by: (capture: Move) => boolean): Work<boolean> {
  const after = new Chess(move.after)
  const replies = after.moves()
  for (const san of replies) {
    const reply = after.move(san)
    let won = false
    for (const next of yield* captures(after)) {
      const total = gainOf(move) - gainOf(reply) + gainOf(next)
      if (!by(next) || total < least) continue
      won = yield* holdsGain(new Chess(next.after), total, least)
      if (won) break
    }
    after.undo()
    if (!won) return false
  }
  return replies.length > 0
}

/** "the king and the rook", "your king and your rook", "two rooks" or "two of your rooks". */
function namePair([a, b]: [Target, Target], whose: string): string {
  if (a.type === b.type) return `${whose === 'your' ? 'two of your' : 'two'} ${NAMES[a.type]}s`
  return `${whose} ${NAMES[a.type]} and ${whose} ${NAMES[b.type]}`
}

/** "your game move a3" at the start of a sentence. A pawn move stays as it is. */
function capitalise(name: string): string {
  return name.startsWith('your ') ? `Y${name.slice(1)}` : name
}

/** How a reply punishes a move, in words, with the reply. */
interface Punishment {
  /** The sentence, given what the move is called in it, for example "Bf4". */
  say: (name: string) => string
  /** Absent when the move is stalemate. */
  reply?: Move
  /** The piece that is lost, when that is the punishment. */
  loses?: { square: Square; type: PieceSymbol }
  /** The move leads to mate or stalemate. */
  endsGame: boolean
}

interface PunishOptions {
  /** What the engine said after the move. */
  evidence?: Evidence
  /** What it said before the move, or after the best one. */
  best?: PositionEval
  /** Look at this reply alone. */
  only?: Uci
}

/**
 * What goes wrong after a move of the user, or undefined when nothing can be
 * shown. Only the engine's own reply is named, except for a mate that needs no
 * engine.
 */
function* punish(before: Chess, move: Move, { evidence, best, only }: PunishOptions): Work<Punishment | undefined> {
  const after = new Chess(move.after)
  const user = move.color
  const opponent = opposite(user)
  const allowed = (reply: Move) => only === undefined || uciOf(reply) === only

  if (after.isStalemate()) {
    return { say: (name) => `After ${name} it is stalemate, so the game is a draw.`, endsGame: true }
  }
  const mate = (yield* mates(after)).find(allowed)
  if (mate) {
    return { say: (name) => `After ${name}, ${plain(mate)} is checkmate.`, reply: mate, endsGame: true }
  }
  for (const forced of yield* movesWhere(after, (san) => san.endsWith('+'))) {
    if (!allowed(forced) || !(yield* forcesMate(forced))) continue
    const say = (name: string) => `After ${name}, ${forced.san} forces checkmate on the next move.`
    return { say, reply: forced, endsGame: true }
  }
  if (!evidence) return undefined

  const expected = evidence.line?.[0] === undefined ? undefined : engineMove(after, evidence.line[0])
  if (losesToMate(evidence, move)) {
    if (!expected || !allowed(expected)) return undefined
    const say = (name: string) => `After ${name}, ${expected.san} leads to a forced checkmate.`
    return { say, reply: expected, endsGame: true }
  }
  // Nothing is said to go wrong when the engine sees no harm.
  const drop = best && cpFor(best, user, user) - cpFor(evidence.value, user, opponent)
  if (drop !== undefined && drop < MIN_DROP) return undefined

  // What the move itself took is set against the loss.
  const taken = gainOf(move)
  function* confirmed(net: number): Work<boolean> {
    if (!evidence || !worthAtLeast(evidence, opponent, balanceFor(before, opponent) + net)) return false
    if (!evidence.line) return drop !== undefined && drop >= DROP_PER_PAWN * net
    if (yield* lineKeeps(move.after, evidence.line, opponent, -taken, net)) return true
    // A pawn may come back when the evaluation speaks for the whole loss.
    const enough = net - 1 >= MIN_MATERIAL && drop !== undefined && drop >= DROP_PER_PAWN * net
    return enough && (yield* lineKeeps(move.after, evidence.line, opponent, -taken, net - 1))
  }

  const claims = evidence.line
    ? [expected?.captured && expected.captured !== 'p' ? yield* captureClaim(expected) : undefined]
    : yield* pieceWins(after)
  for (const claim of claims) {
    if (!claim || !allowed(claim.move)) continue
    const net = claim.worth - taken
    if (taken > 0 && (move.promotion || claim.terms.startsWith(' for a ') || net < MIN_MATERIAL)) continue
    if (!(yield* confirmed(net))) continue
    return {
      say: yield* lossInWords(before, move, claim),
      reply: claim.move,
      loses: { square: claim.square, type: claim.victim },
      endsGame: false,
    }
  }

  if (taken > 0 || !expected || !allowed(expected) || !mayFork(after, expected.san)) return undefined
  const pair = yield* forkTargets(expected, evidence.line?.slice(1))
  if (!pair) return undefined
  const say = (name: string) => `After ${name}, ${expected.san} attacks ${namePair(pair, 'your')} at once.`
  return { say, reply: expected, endsGame: false }
}

/** The sentence for a piece that is lost after a move. */
function* lossInWords(before: Chess, move: Move, claim: CaptureClaim): Work<(name: string) => string> {
  const { victim, square, terms } = claim
  const { san } = claim.move
  const piece = `your ${NAMES[victim]}`
  if (move.captured) {
    const got = NAMES[move.captured]
    return (name) => `After ${name}, ${san} wins ${piece}, and you only got a ${got} for it.`
  }
  const wasThere =
    square !== move.to && before.get(square)?.type === victim && before.get(square)?.color === move.color
  if (wasThere) {
    const passed = afterPass(before.fen())
    const old = passed && legalMove(passed, uciOf(claim.move))
    if (old?.captured === victim && ((yield* captureClaim(old))?.worth ?? 0) >= MIN_MATERIAL) {
      return (name) => `${capitalise(name)} does not save ${piece} on ${square}: ${san} wins it${terms}.`
    }
    const after = new Chess(move.after)
    if (
      terms === FREE &&
      before.attackers(square, move.color).length > 0 &&
      after.attackers(square, move.color).length === 0
    ) {
      return (name) => `${capitalise(name)} leaves ${piece} on ${square} undefended: ${san} wins it for free.`
    }
  }
  return (name) => `After ${name}, ${san} wins ${piece}${terms}.`
}

/**
 * Whether another move of the user really avoids a punishment, so that it can
 * be held against the move that was punished.
 */
function* avoids(fault: Punishment, other: Move, evidence: Evidence | undefined): Work<boolean> {
  const after = new Chess(other.after)
  if (losesToMate(evidence, other) || hasMate(after)) return false
  if (!fault.reply || fault.endsGame) return true
  const { loses } = fault
  const again = legalMove(after, uciOf(fault.reply))
  if (!loses) {
    // A fork that is still there, or only put off by a check.
    return !after.isCheck() && (!again || (yield* forkTargets(again, undefined)) === undefined)
  }
  const piece = after.get(loses.square)
  const still = piece?.type === loses.type && piece.color === other.color
  if (again?.captured === loses.type) return yield* isSafe(after, victimSquare(again))
  // A check only puts the loss off, unless the piece or the attacker is gone.
  if (!after.isCheck() || !still || after.get(fault.reply.from)?.color === other.color) return true
  const attacker = after.get(fault.reply.from)
  if (attacker?.type !== fault.reply.piece) return true
  return evidence?.line !== undefined && (yield* lineKeeps(other.after, evidence.line, other.color, gainOf(other), 0))
}

/**
 * Whether every capture of the piece on a square is shown to win nothing:
 * neither by the exchange on that square nor by any series of captures. More
 * than the absence of a claim that it can be won.
 */
function* isSafe(position: Chess, square: Square): Work<boolean> {
  for (const capture of yield* captures(position)) {
    if (victimSquare(capture) !== square) continue
    if (capture.san.endsWith('#') || seeMove(position, capture) > 0) return false
    if ((yield* canReach(new Chess(capture.after), -gainOf(capture), 0)) !== true) return false
  }
  return true
}

interface PraiseOptions {
  evidence?: Evidence
  /** What the position after the game move is worth to the user, in centipawns. */
  gameValue?: number
  last?: CaptureBefore
}

/**
 * What a move that solves the drill does, or undefined when nothing can be
 * shown. `game` is the move played in the game: something that it did as well
 * is not what makes the other move better, and is left out.
 */
function* praise(
  before: Chess,
  move: Move,
  game: Move,
  { evidence, gameValue, last }: PraiseOptions,
): Work<string | undefined> {
  const { san } = move
  const after = new Chess(move.after)
  if (after.isCheckmate()) return `${plain(move)} is checkmate.`
  if (yield* forcesMate(move)) return `${san} forces checkmate on the next move.`
  if (after.isDraw() || losesToMate(evidence, move)) return undefined

  const gameClaim = yield* captureClaim(game)
  const claim = yield* captureClaim(move)
  const better = claim && claim.worth > (gameClaim?.worth ?? 0) ? claim : undefined
  const takesBack = better !== undefined && last?.to === better.square
  if (better && takesBack) return `${san} takes back on ${move.to}.`
  const keeps = function* (least: number): Work<boolean> {
    return evidence?.line !== undefined && (yield* lineKeeps(move.after, evidence.line, move.color, gainOf(move), least))
  }
  // Won at the end of the engine's line too. One pawn may come back there when
  // the evaluation speaks for the whole gain.
  let kept = false
  if (better) {
    const swing = evidence && gameValue && cpFor(evidence.value, move.color, evidence.toMove) - gameValue
    const clear = swing !== undefined && swing >= DROP_PER_PAWN * better.worth
    kept =
      evidence !== undefined &&
      worthAtLeast(evidence, move.color, balanceFor(before, move.color) + better.worth) &&
      ((yield* keeps(better.worth)) || (clear && better.worth > 1 && (yield* keeps(better.worth - 1))))
  }
  if (better && better.victim !== 'p') {
    if (kept) return `${san} wins a ${NAMES[better.victim]}${better.terms}.`
    if (!evidence?.line || (yield* keeps(1))) {
      return `${san} takes a ${NAMES[better.victim]}${yield* plainTerms(move)}.`
    }
  }

  const pair = yield* forkTargets(move, evidence?.line)
  if (pair) return `${san} attacks ${namePair(pair, 'the')} at once.`

  const saved = yield* rescues(before, move, game, evidence)
  const onlyThis = saved.find((each) => !each.gameToo)
  if (onlyThis) return onlyThis.text

  if (move.promotion && (yield* standsSafely(after, move.to)) && (yield* wins(move, gainOf(move)))) {
    const holds =
      !evidence?.line || (yield* lineKeeps(move.after, evidence.line, move.color, gainOf(move), gainOf(move)))
    if (holds) return `${san} makes a new ${NAMES[move.promotion]}, and it cannot be won back.`
  }
  // The game move may have dealt with the danger too, only less well.
  if (saved.length > 0) return saved[0].text

  if (yield* losesNothing(move, evidence)) {
    const threat = yield* newThreat(before, move, after, evidence)
    if (threat) return threat
  }
  return better && kept ? `${san} wins a pawn${better.terms}.` : undefined
}

/** A danger that a move ends. */
interface Rescue {
  text: string
  /** The move from the game ended it as well. */
  gameToo: boolean
}

/** The dangers that the move ends: mates in one, then pieces that could be won. */
function* rescues(before: Chess, move: Move, game: Move, evidence: Evidence | undefined): Work<Rescue[]> {
  const passed = afterPass(before.fen())
  if (!passed) return []
  const { san } = move
  const after = new Chess(move.after)
  const afterGame = new Chess(game.after)
  const found: Rescue[] = []
  const threats = yield* mates(passed)
  // A check only puts the mate off.
  if (threats.length > 0 && !after.isCheck() && !hasMate(after)) {
    const missed = threats.find((mate) => legalMove(afterGame, uciOf(mate))?.san.endsWith('#'))
    found.push({ text: `${san} stops ${plain(missed ?? threats[0])}, which is checkmate.`, gameToo: !missed })
  }

  const dangers = yield* pieceWins(passed)
  if (dangers.length === 0) return found
  // The line shows a piece that is caught later, which no capture shows now.
  if (evidence?.line && !(yield* lineKeeps(move.after, evidence.line, move.color, gainOf(move), 0))) return found
  for (const { victim, square } of dangers) {
    const moved = move.from === square
    if ((!moved && after.isCheck()) || !(yield* isSafe(after, moved ? move.to : square))) continue
    const guards =
      after.attackers(square, move.color).includes(move.to) &&
      !before.attackers(square, move.color).includes(move.from)
    const name = NAMES[victim]
    // Without a line, or with a bad evaluation, it may be caught on its next square.
    const looked = evidence?.line && worthAtLeast(evidence, move.color, balanceFor(after, move.color))
    if (moved && !looked && move.captured) continue
    const text = moved
      ? looked
        ? `${san} gets the ${name} out of danger.`
        : `${san} moves the ${name} that was attacked.`
      : guards
        ? `${san} protects the ${name} on ${square}.`
        : `${san} keeps the ${name} on ${square} safe.`
    let gameToo = true
    const at = game.from === square ? game.to : square
    for (const reply of yield* captures(afterGame)) {
      if (victimSquare(reply) !== at) continue
      if (((yield* captureClaim(reply))?.worth ?? 0) >= MIN_MATERIAL) gameToo = false
    }
    found.push({ text, gameToo })
  }
  return found
}

/** Something the move threatens that was not possible before it. */
function* newThreat(
  before: Chess,
  move: Move,
  after: Chess,
  evidence: Evidence | undefined,
): Work<string | undefined> {
  const { san, color } = move
  if (!(yield* standsSafely(after, move.to))) return undefined

  const passed = afterPass(move.after)
  if (passed) {
    const [mate] = yield* mates(passed)
    if (mate) return `${san} threatens ${plain(mate)}, which would be checkmate.`
    const already = new Set((yield* pieceWins(before)).map((claim) => claim.square))
    const next = (yield* pieceWins(passed)).find((claim) => !already.has(claim.square))
    if (next && next.move.from !== move.to) {
      return `${san} threatens ${next.move.san}, which would win a ${NAMES[next.victim]}.`
    }
    if (next) {
      const name = NAMES[next.victim]
      // It may still take something before it is lost.
      const taken = (capture: Move) => capture.captured === next.victim
      const agreed =
        !evidence?.line || (yield* lineKeeps(move.after, evidence.line, color, gainOf(move), MIN_MATERIAL))
      if (agreed && (yield* winsAnyway(move, MIN_MATERIAL, taken))) {
        return `${san} wins the ${name} on ${next.square}: it has no safe square.`
      }
      return `${san} attacks the ${name} on ${next.square}.`
    }
  }

  for (const cell of after.board().flat()) {
    if (!cell || cell.color === color || cell.type === 'p' || cell.type === 'k') continue
    if (!after.attackers(cell.square, color).includes(move.to)) continue
    if (!pinLine(after, cell.square) || pinLine(before, cell.square)) continue
    return `${san} pins the ${NAMES[cell.type]} on ${cell.square} to the king.`
  }
  return undefined
}

/** Explains the answers to one "find the better move" drill. */
export interface FindBetterMoveExplainer {
  /**
   * Explains an answer. The first sentence says what goes wrong after the
   * user's own wrong move, or else after the move from the game. The second
   * says what the better move does: the one the user found, or else the
   * engine's. When the better move forces mate, only that is said, and what
   * else ends the game.
   *
   * @param result The verdict on the attempt, with what the engine found.
   */
  explain: (attemptUci: Uci, result: Pick<DrillResult, 'correct' | 'searched'>) => Work<Explanation>
  /**
   * The slow parts that do not depend on the answer. Doing them while the
   * user is thinking makes the explanation ready sooner. Optional.
   */
  prepare: () => Work<void>
}

/**
 * Makes the explainer of a drill. Nothing is worked out until it is asked for,
 * and what several answers need is worked out once.
 *
 * @param last Finds the capture that led to the position, if one did: taking
 *   back is then not called a win.
 */
export function findBetterMoveExplainer(
  drill: FindBetterMoveDrill,
  last?: () => Work<CaptureBefore | undefined>,
): FindBetterMoveExplainer {
  const before = new Chess(drill.fen)
  const game = legalMove(before, drill.playedUci)
  const stored = legalMove(before, drill.bestUci)
  // Next to a mate in one nothing else is the best move, as in the judge.
  const findBest = shared(function* () {
    return stored?.san.endsWith('#') ? stored : ((yield* mates(new Chess(drill.fen)))[0] ?? stored)
  })
  const gamePunishment = shared(function* () {
    return game && (yield* punish(before, game, { evidence: afterMove(game, drill.evals?.after), best: drill.evals?.before }))
  })
  // Does the best move win by force and by mate? Then nothing else matters.
  const mating = shared(function* () {
    const best = yield* findBest()
    return best !== undefined && (best.san.endsWith('#') || (yield* forcesMate(best)))
  })
  const storedReason = shared(function* () {
    const best = yield* findBest()
    if (!best || !game) return undefined
    const evidence = forBest(before, drill.evals?.before, best)
    return yield* praise(before, best, game, { evidence, gameValue, last: last && (yield* last()) })
  })
  const after = drill.evals?.after
  const gameValue = after && game && cpFor(after, game.color, opposite(game.color))
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' ')

  /** The fault of the game move, when the move that is praised next to it avoids that. */
  function* gameFault(better: Move, evidence: Evidence | undefined): Work<string | undefined> {
    const fault = yield* gamePunishment()
    if (!game || !fault || !(yield* avoids(fault, better, evidence))) return undefined
    return fault.say(`your game move ${plain(game)}`)
  }

  function* explain(
    attemptUci: Uci,
    { correct, searched }: Pick<DrillResult, 'correct' | 'searched'>,
  ): Work<Explanation> {
    const best = yield* findBest()
    if (!best || !game) return { text: '' }
    const attempt = engineMove(before, attemptUci)
    const bestEvidence = forBest(before, drill.evals?.before, best)

    if (correct) {
      const found = attempt ?? best
      // The verdict on another mating move already says that it is mate.
      if (found.san.endsWith('#')) {
        return { text: uciOf(found) === drill.bestUci ? `${plain(found)} is checkmate.` : '' }
      }
      if (found.lan === best.lan) {
        const reason = yield* storedReason()
        const text = (yield* mating()) ? reason : join(yield* gameFault(best, bestEvidence), reason)
        return { text: text || `The engine prefers ${best.san} to your game move ${plain(game)}.` }
      }
      // The verdict names the engine's choice, so its reason is only given when
      // there is none for the move that was found.
      const evidence = afterMove(found, searched?.attempt)
      const fault = yield* gameFault(found, evidence)
      const reason = yield* praise(before, found, game, { evidence, gameValue, last: last && (yield* last()) })
      return { text: join(fault, reason ?? (yield* storedReason())) }
    }

    const isGame = attempt?.lan === game.lan
    const own = isGame
      ? yield* gamePunishment()
      : attempt &&
        (yield* punish(before, attempt, {
          evidence: afterMove(attempt, searched?.attempt),
          best: searched?.best ?? drill.evals?.before,
        }))
    const reason = yield* storedReason()
    // Next to a mate only the end of the game is worth a word.
    const worthy = own && attempt && (own.endsGame || (!(yield* mating()) && (yield* avoids(own, best, bestEvidence))))
    if (worthy) return { text: join(own.say(plain(attempt)), reason), replyUci: own.reply && uciOf(own.reply) }
    if (reason || (yield* mating()) || isGame) return { text: reason ?? '' }
    return { text: (yield* gameFault(best, bestEvidence)) ?? '' }
  }

  function* prepare(): Work<void> {
    yield* storedReason()
    yield* gamePunishment()
    yield* mating()
  }
  return { explain, prepare }
}

/**
 * Explains the threat in a "spot the threat" drill. No engine has looked at
 * this position, so only what the board shows is said.
 *
 * @param threatUci The threat shown to the user, one of `drill.threats`.
 */
export function* explainSpotThreat(drill: SpotThreatDrill, threatUci: Uci): Work<Explanation> {
  const threat = legalMove(new Chess(drill.threatFen), threatUci)
  if (!threat) return { text: '' }
  if (threat.san.endsWith('#')) return { text: `${plain(threat)} is checkmate.` }
  if (!threat.captured) return { text: '' }
  return { text: `${threat.san} takes your ${NAMES[threat.captured]}${yield* plainTerms(threat)}.` }
}

/**
 * Explains a "safe or blunder" drill: how the reply punishes a blunder, or
 * that a safe move leaves nothing to be won at once.
 *
 * @param last As for `findBetterMoveExplainer`.
 */
export function* explainSafeOrBlunder(
  drill: SafeOrBlunderDrill,
  last?: () => Work<CaptureBefore | undefined>,
): Work<Explanation> {
  const before = new Chess(drill.fen)
  const move = legalMove(before, drill.candidateUci)
  if (!move) return { text: '' }
  const evidence = afterMove(move, drill.evals?.after)
  const after = new Chess(move.after)
  if (drill.isBlunder) {
    const only = drill.refutationUci
    const fault = yield* punish(before, move, { evidence, best: drill.evals?.before, only })
    if (fault) return { text: fault.say(plain(move)), replyUci: fault.reply && uciOf(fault.reply) }
    // The verdict names the reply, so what it takes can be said in any case.
    const reply = legalMove(after, only)
    if (!reply?.captured) return { text: '' }
    return { text: `${reply.san} takes your ${NAMES[reply.captured]}${yield* plainTerms(reply)}.`, replyUci: only }
  }

  if (after.isGameOver() || hasMate(after) || losesToMate(evidence, move)) return { text: '' }
  const { san, color } = move
  const gained = gainOf(move)
  const keeps = function* (least: number): Work<boolean> {
    return !evidence?.line || (yield* lineKeeps(move.after, evidence.line, color, gained, least))
  }
  if (!(yield* keeps(0))) return { text: '' }
  const claim = yield* captureClaim(move)
  const holds = !evidence || worthAtLeast(evidence, color, balanceFor(after, color))
  if (claim && claim.worth >= MIN_MATERIAL && holds && (yield* keeps(claim.worth))) {
    // Taking back is no win.
    if (last && (yield* last())?.to === claim.square) return { text: `${san} takes back on ${move.to}.` }
    return { text: `${san} wins a ${NAMES[claim.victim]}${claim.terms}.` }
  }
  if ((yield* canReach(after, 0, 1)) === false && (yield* keeps(gained))) {
    return { text: `After ${san} your opponent has no mate in one and no capture that wins anything.` }
  }
  // Taking back what the move took is no win for the opponent.
  if (gained === 0 || (yield* canReach(after, -gained, 1)) !== false) return { text: '' }
  const even = yield* canReach(after, -gained, 0)
  // More may be won than the captures show, and then "even" says too little.
  if (even === undefined || (even && evidence?.line && (yield* keeps(MIN_MATERIAL)))) return { text: '' }
  return {
    text: even ? `${san} is an even trade at worst.` : `After ${san} you stay ahead, whatever your opponent takes.`,
  }
}

/** The opponent's capture just before the move at `ply` of a game, if there was one. */
export function* captureBefore(moves: string, ply: number): Work<CaptureBefore | undefined> {
  const chess = new Chess()
  let last: Move | undefined
  for (const san of moves.split(/\s+/).filter(Boolean).slice(0, ply)) {
    try {
      last = chess.move(san)
    } catch {
      return undefined
    }
    yield
  }
  return last?.captured ? { to: last.to, lost: last.captured } : undefined
}
