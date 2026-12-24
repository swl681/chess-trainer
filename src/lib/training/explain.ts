/**
 * Says in plain words why a move is good or bad, for the feedback after a
 * drill is answered.
 *
 * Every sentence is checked on the board before it is given. The stored labels
 * of a mistake are not read at all: they are patterns, and can be wrong or
 * out of date. When nothing can be shown to be true, less is said, or nothing.
 *
 * What the words mean, and what is checked for them:
 *
 * - "is checkmate": the move is legal and gives checkmate.
 * - "forces checkmate on the next move": the move gives check, and every legal
 *   answer to it allows a mate in one.
 * - "wins a bishop": the move takes it, and afterwards no series of captures,
 *   promotions and answers to check, on any square, gets the material back
 *   (`holdsGain`), not even one that starts with a quiet check. The other side must also have no mate in one. After a move
 *   of the user that took something itself, that is counted as well.
 * - "for free": in addition nothing can legally take on that square.
 * - "wins a rook for a knight": the capturing piece can be taken, and the
 *   difference between the two is kept.
 * - "attacks the king and the rook at once": the moved piece attacks both, any
 *   capture of it loses material, and whatever the other side answers, the
 *   moved piece can then win at least `MIN_MATERIAL`.
 *
 * Other quiet moves that set up something new are not looked at.
 */
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js'
import { MIN_MATERIAL } from '../classify'
import { PIECE_VALUE, afterPass, coords, opposite, pinLine, seeMove } from '../classify/board'
import { legalMove } from './drills'
import type { FindBetterMoveDrill, SafeOrBlunderDrill, SpotThreatDrill, Uci } from './types'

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
function movesWhere(chess: Chess, test: (san: string) => boolean): Move[] {
  return chess
    .moves()
    .filter(test)
    .map((san) => {
      const move = chess.move(san)
      chess.undo()
      return move
    })
}

function captures(chess: Chess): Move[] {
  return movesWhere(chess, (san) => san.includes('x'))
}

function mates(chess: Chess): Move[] {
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
function reaches(chess: Chess, score: number, goal: number, budget: { nodes: number }, checks = false): boolean {
  budget.nodes -= 1
  if (budget.nodes < 0) throw new TooDeep()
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
    const refuted = reaches(chess, -score - gain, 1 - goal, budget)
    chess.undo()
    if (!refuted) return true
  }
  return false
}

/** `reaches` within the budget, or undefined when that is not enough to tell. */
function canReach(chess: Chess, score: number, goal: number, checks = false): boolean | undefined {
  try {
    return reaches(chess, score, goal, { nodes: MAX_NODES }, checks)
  } catch (error) {
    if (error instanceof TooDeep) return undefined
    throw error
  }
}

/**
 * Whether the side that has just moved stays `least` pawns or more ahead of
 * where it was, `gained` being what it has won so far.
 */
function holdsGain(chess: Chess, gained: number, least: number): boolean {
  const replies = chess.moves()
  // Without a legal move it is mate, or else stalemate.
  if (replies.length === 0) return chess.isCheck()
  if (chess.isInsufficientMaterial() || replies.some((san) => san.endsWith('#'))) return false
  return canReach(chess, -gained, 1 - least, true) === false
}

/** Whether playing the move wins at least `least` pawns that cannot be won back. */
function wins(move: Move, least: number): boolean {
  return gainOf(move) >= least && holdsGain(new Chess(move.after), gainOf(move), least)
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

/** Checks that a capture wins the piece it takes, or wins it for a smaller one. */
function captureClaim(move: Move): CaptureClaim | undefined {
  if (!move.captured) return undefined
  const victim = move.captured
  const value = PIECE_VALUE[victim]
  const claim = { move, victim, square: victimSquare(move) }
  const recaptures = captures(new Chess(move.after)).some((reply) => reply.to === move.to)
  if (wins(move, value)) {
    return { ...claim, worth: value, terms: recaptures ? ', and taking back does not help' : ' for free' }
  }
  const difference = value - PIECE_VALUE[move.piece]
  if (recaptures && move.piece !== 'k' && difference >= MIN_MATERIAL && wins(move, difference)) {
    return { ...claim, worth: difference, terms: ` for a ${NAMES[move.piece]}` }
  }
  return undefined
}

/**
 * The captures of the side to move that were shown to win a piece (not a
 * pawn), the best first. A capture without a recapture comes before another of
 * the same worth.
 */
function pieceWins(position: Chess, allowed: (move: Move) => boolean = () => true): CaptureClaim[] {
  return captures(position)
    .filter((move) => move.captured !== 'p' && (!move.promotion || move.promotion === 'q') && allowed(move))
    .flatMap((move) => captureClaim(move) ?? [])
    .sort((a, b) => b.worth - a.worth || Number(b.terms === ' for free') - Number(a.terms === ' for free'))
}

/** Whether the move gives check and mate follows on the next move, whatever the answer. */
function forcesMate(move: Move): boolean {
  if (!move.san.endsWith('+')) return false
  const after = new Chess(move.after)
  return after.moves().every((reply) => {
    after.move(reply)
    const mated = hasMate(after)
    after.undo()
    return mated
  })
}

/** Whether the piece that has just moved to a square can only be taken at a loss, or not at all. */
function standsSafely(after: Chess, square: Square): boolean {
  return captures(after).every((reply) => victimSquare(reply) !== square || seeMove(after, reply) < 0)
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

/** The two best targets of a fork made by the move, once it is shown to win material. */
function forkTargets(move: Move): [Target, Target] | undefined {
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
  if (targets.length < 2 || !standsSafely(after, move.to)) return undefined
  const replies = after.moves()
  const wonAnyway = replies.every((san) => {
    const reply = after.move(san)
    const won = captures(after).some((next) => {
      if (next.from !== move.to) return false
      const total = gainOf(move) - gainOf(reply) + gainOf(next)
      return total >= MIN_MATERIAL && holdsGain(new Chess(next.after), total, MIN_MATERIAL)
    })
    after.undo()
    return won
  })
  return replies.length > 0 && wonAnyway ? [targets[0], targets[1]] : undefined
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
  /** The move leads to mate or stalemate. */
  endsGame: boolean
}

/**
 * What goes wrong after a move of the user, or undefined when nothing can be
 * shown. A loss that the better move would not have prevented either is left
 * out, because it is not what was wrong with this move.
 *
 * @param only Look at this reply alone.
 */
function punish(before: Chess, move: Move, better?: Move, only?: Uci): Punishment | undefined {
  const after = new Chess(move.after)
  const allowed = (reply: Move) => only === undefined || uciOf(reply) === only

  if (after.isStalemate()) {
    return { say: (name) => `After ${name} it is stalemate, so the game is a draw.`, endsGame: true }
  }
  const mate = mates(after).find(allowed)
  if (mate) {
    return { say: (name) => `After ${name}, ${plain(mate)} is checkmate.`, reply: mate, endsGame: true }
  }
  const forced = movesWhere(after, (san) => san.endsWith('+')).find((reply) => allowed(reply) && forcesMate(reply))
  if (forced) {
    const say = (name: string) => `After ${name}, ${forced.san} forces checkmate on the next move.`
    return { say, reply: forced, endsGame: true }
  }

  const afterBetter = better && new Chess(better.after)
  const unavoidable = (claim: CaptureClaim) => {
    // A check only puts the loss off, so it proves nothing about it.
    const same = afterBetter && legalMove(afterBetter, uciOf(claim.move))
    if (!afterBetter || !same || same.captured !== claim.victim) return false
    return (captureClaim(same)?.worth ?? 0) >= claim.worth
  }
  // What the move itself took is set against the loss.
  const taken = gainOf(move)
  const claim = pieceWins(after, allowed).find(
    (claim) =>
      !unavoidable(claim) &&
      (taken === 0 || (!move.promotion && !claim.terms.startsWith(' for a ') && claim.worth - taken >= MIN_MATERIAL)),
  )
  if (claim) {
    const { victim, square, terms } = claim
    const piece = `your ${NAMES[victim]}`
    const moved = square === move.to
    const passed = moved ? undefined : afterPass(before.fen())
    const wasThere = !moved && before.get(square)?.type === victim && before.get(square)?.color === move.color
    const old = passed && legalMove(passed, uciOf(claim.move))
    let say = (name: string) => `After ${name}, ${claim.move.san} wins ${piece}${terms}.`
    if (move.captured) {
      const got = NAMES[move.captured]
      say = (name) => `After ${name}, ${claim.move.san} wins ${piece}, and you only got a ${got} for it.`
    } else if (wasThere && passed && old?.captured === victim && (captureClaim(old)?.worth ?? 0) >= MIN_MATERIAL) {
      say = (name) => `${capitalise(name)} does not save ${piece} on ${square}: ${claim.move.san} wins it${terms}.`
    } else if (
      wasThere &&
      terms === ' for free' &&
      before.attackers(square, move.color).length > 0 &&
      after.attackers(square, move.color).length === 0
    ) {
      say = (name) => `${capitalise(name)} leaves ${piece} on ${square} undefended: ${claim.move.san} wins it for free.`
    }
    return { say, reply: claim.move, endsGame: false }
  }

  if (taken > 0) return undefined
  for (const reply of movesWhere(after, (san) => mayFork(after, san)).filter(allowed)) {
    const pair = forkTargets(reply)
    const sameFork = pair && afterBetter && legalMove(afterBetter, uciOf(reply))
    if (!pair || (sameFork && forkTargets(sameFork))) continue
    const say = (name: string) => `After ${name}, ${reply.san} attacks ${namePair(pair, 'your')} at once.`
    return { say, reply, endsGame: false }
  }
  return undefined
}

/**
 * What a move that solves the drill does, or undefined when nothing can be
 * shown. `game` is the move played in the game: something that it did as well
 * is not what makes the other move better, and is left out.
 */
function praise(before: Chess, move: Move, game: Move, last?: CaptureBefore): string | undefined {
  const { san, color } = move
  const after = new Chess(move.after)
  if (after.isCheckmate()) return `${plain(move)} is checkmate.`
  if (forcesMate(move)) return `${san} forces checkmate on the next move.`
  if (after.isDraw()) return undefined

  const gameClaim = captureClaim(game)
  const claim = captureClaim(move)
  const better = claim && claim.worth > (gameClaim?.worth ?? 0) ? claim : undefined
  const takesBack = better !== undefined && last?.to === better.square
  if (takesBack && !better.terms.startsWith(' for a ')) {
    return `${san} takes back: a ${NAMES[better.victim]} for the ${NAMES[last.lost]} you just lost.`
  }
  if (better && !takesBack && better.victim !== 'p') return `${san} wins a ${NAMES[better.victim]}${better.terms}.`

  const pair = forkTargets(move)
  if (pair) return `${san} attacks ${namePair(pair, 'the')} at once.`

  const saved = rescues(before, move, after, game)
  const onlyThis = saved.find((each) => !each.gameToo)
  if (onlyThis) return onlyThis.text

  if (move.promotion && standsSafely(after, move.to) && wins(move, gainOf(move))) {
    return `${san} makes a new ${NAMES[move.promotion]}, and it cannot be won back.`
  }

  const threat = newThreat(before, move, after, color)
  if (threat) return threat
  if (better && !takesBack) return `${san} wins a pawn${better.terms}.`
  // The game move may have dealt with the danger too, only less well.
  return saved[0]?.text
}

/**
 * Whether every capture of the piece on a square is shown to win nothing:
 * neither by the exchange on that square nor by any series of captures. More
 * than the absence of a claim that it can be won.
 */
function isSafe(position: Chess, square: Square): boolean {
  return captures(position).every((capture) => {
    if (victimSquare(capture) !== square) return true
    if (capture.san.endsWith('#') || seeMove(position, capture) > 0) return false
    return canReach(new Chess(capture.after), -gainOf(capture), 0) === true
  })
}

/** A danger that a move ends. */
interface Rescue {
  text: string
  /** The move from the game ended it as well. */
  gameToo: boolean
}

/** The dangers that the move ends: mates in one, then pieces that could be won. */
function rescues(before: Chess, move: Move, after: Chess, game: Move): Rescue[] {
  const passed = afterPass(before.fen())
  if (!passed) return []
  const { san } = move
  const found: Rescue[] = []
  const afterGame = new Chess(game.after)
  const threats = mates(passed)
  // A check only puts the mate off.
  if (threats.length > 0 && !after.isCheck() && !hasMate(after)) {
    const missed = threats.find((mate) => legalMove(afterGame, uciOf(mate))?.san.endsWith('#'))
    found.push({ text: `${san} stops ${plain(missed ?? threats[0])}, which is checkmate.`, gameToo: !missed })
  }

  // Whether a capture on the square still wins the piece there.
  const inDanger = (position: Chess, square: Square) =>
    captures(position).some(
      (reply) => victimSquare(reply) === square && (captureClaim(reply)?.worth ?? 0) >= MIN_MATERIAL,
    )
  for (const { victim, square } of pieceWins(passed)) {
    const moved = move.from === square
    if ((!moved && after.isCheck()) || !isSafe(after, moved ? move.to : square)) continue
    const guards =
      after.attackers(square, move.color).includes(move.to) &&
      !before.attackers(square, move.color).includes(move.from)
    const what = moved
      ? `gets the ${NAMES[victim]} out of danger`
      : guards
        ? `protects the ${NAMES[victim]} on ${square}`
        : `keeps the ${NAMES[victim]} on ${square} safe`
    found.push({ text: `${san} ${what}.`, gameToo: !inDanger(afterGame, game.from === square ? game.to : square) })
  }
  return found
}

/** Something the move threatens that was not possible before it. */
function newThreat(before: Chess, move: Move, after: Chess, color: Color): string | undefined {
  const { san } = move
  if (!standsSafely(after, move.to)) return undefined

  const passed = afterPass(move.after)
  if (passed) {
    const [mate] = mates(passed)
    if (mate) return `${san} threatens ${plain(mate)}, which would be checkmate.`
    const already = new Set(pieceWins(before).map((claim) => claim.square))
    const next = pieceWins(passed).find((claim) => !already.has(claim.square))
    if (next) {
      if (next.move.from === move.to) return `${san} attacks the ${NAMES[next.victim]} on ${next.square}.`
      return `${san} threatens ${next.move.san}, which would win a ${NAMES[next.victim]}.`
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
   * engine's.
   *
   * @param correct Whether the attempt was judged right.
   */
  explain: (attemptUci: Uci, correct: boolean) => Explanation
  /**
   * The slow parts that do not depend on the answer. Running them while the
   * user is thinking makes the explanation ready with the verdict. Optional.
   */
  prepare: readonly (() => void)[]
  /** The slow part of explaining a wrong attempt, for while the engine judges it. Optional. */
  consider: (attemptUci: Uci) => void
}

/** Makes a function that does the work the first time only. */
export function once<T>(work: () => T): () => T {
  let done: { value: T } | undefined
  return () => (done ??= { value: work() }).value
}

/**
 * Makes the explainer of a drill. Nothing is worked out until it is asked for.
 *
 * @param last The capture that led to the position, if one did: taking back is
 *   then not called a win.
 */
export function findBetterMoveExplainer(
  drill: FindBetterMoveDrill,
  last?: () => CaptureBefore | undefined,
): FindBetterMoveExplainer {
  const before = new Chess(drill.fen)
  const game = legalMove(before, drill.playedUci)
  const stored = legalMove(before, drill.bestUci)
  // Next to a mate in one nothing else is the best move, as in the judge.
  const best = stored?.san.endsWith('#') ? stored : (mates(before)[0] ?? stored)
  if (!best || !game) return { explain: () => ({ text: '' }), prepare: [], consider: () => {} }

  const mating = best.san.endsWith('#')
  const gamePunishment = once(() => punish(before, game, best))
  const gameFault = () => gamePunishment()?.say(`your game move ${plain(game)}`)
  const bestReason = once(() => praise(before, best, game, last?.()))
  const punishments = new Map<string, () => Punishment | undefined>([[game.lan, gamePunishment]])
  const punishmentOf = (attempt: Move) => {
    const known = punishments.get(attempt.lan) ?? once(() => punish(before, attempt, best))
    punishments.set(attempt.lan, known)
    return known()
  }
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' ')

  function explain(attemptUci: Uci, correct: boolean): Explanation {
    if (!best || !game) return { text: '' }
    const attempt = legalMove(before, attemptUci)
    if (correct) {
      const found = attempt ?? best
      // The verdict on another mating move already says that it is mate.
      if (found.san.endsWith('#')) return { text: uciOf(found) === drill.bestUci ? `${plain(found)} is checkmate.` : '' }
      const isBest = found.lan === best.lan
      const text = join(gameFault(), (isBest ? undefined : praise(before, found, game, last?.())) ?? bestReason())
      // The verdict on another good move already names the engine's choice.
      if (text || !isBest) return { text }
      return { text: `The engine prefers ${best.san} to your game move ${plain(game)}.` }
    }
    const own = attempt && punishmentOf(attempt)
    // Next to a mate in one only the end of the game is worth a word.
    if (own && (own.endsGame || !mating)) {
      return { text: join(own.say(attempt ? plain(attempt) : ''), bestReason()), replyUci: own.reply && uciOf(own.reply) }
    }
    if (mating || !attempt || attempt.lan === game.lan) return { text: bestReason() ?? '' }
    return { text: bestReason() ?? gameFault() ?? '' }
  }
  function consider(attemptUci: Uci) {
    const attempt = legalMove(before, attemptUci)
    if (attempt) punishmentOf(attempt)
  }
  return { explain, prepare: [bestReason, gamePunishment], consider }
}

/**
 * Explains the threat in a "spot the threat" drill.
 *
 * @param threatUci The threat shown to the user, one of `drill.threats`.
 */
export function explainSpotThreat(drill: SpotThreatDrill, threatUci: Uci): Explanation {
  const position = new Chess(drill.threatFen)
  const threat = legalMove(position, threatUci)
  if (!threat) return { text: '' }
  if (threat.san.endsWith('#')) return { text: `${plain(threat)} is checkmate.` }
  if (!threat.captured) return { text: '' }
  const claim = captureClaim(threat)
  if (claim) return { text: `${threat.san} wins your ${NAMES[claim.victim]}${claim.terms}.` }
  return { text: `${threat.san} takes your ${NAMES[threat.captured]} on ${victimSquare(threat)}.` }
}

/**
 * Explains a "safe or blunder" drill: how the reply punishes a blunder, or
 * that a safe move leaves nothing to be won at once.
 */
export function explainSafeOrBlunder(drill: SafeOrBlunderDrill): Explanation {
  const before = new Chess(drill.fen)
  const move = legalMove(before, drill.candidateUci)
  if (!move) return { text: '' }
  if (drill.isBlunder) {
    const fault = punish(before, move, undefined, drill.refutationUci)
    return { text: fault?.say(plain(move)) ?? '', replyUci: fault?.reply && uciOf(fault.reply) }
  }

  const after = new Chess(move.after)
  if (after.isGameOver() || hasMate(after)) return { text: '' }
  if (canReach(after, 0, 1) === false) {
    return { text: `After ${move.san} your opponent has no mate in one and no capture that wins anything.` }
  }
  // Taking back what the move took is no win for the opponent.
  return { text: canReach(after, -gainOf(move), 1) === false ? `${move.san} is an even trade at worst.` : '' }
}

/** The opponent's capture just before the move at `ply` of a game, if there was one. */
export function captureBefore(moves: string, ply: number): CaptureBefore | undefined {
  const chess = new Chess()
  try {
    let last: Move | undefined
    for (const san of moves.split(/\s+/).filter(Boolean).slice(0, ply)) last = chess.move(san)
    return last?.captured ? { to: last.to, lost: last.captured } : undefined
  } catch {
    return undefined
  }
}
