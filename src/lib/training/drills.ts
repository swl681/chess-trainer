/**
 * Builds drills from the user's own analysed games. Everything here is pure
 * and synchronous: no engine, no storage, no randomness. The same input
 * always gives the same drills in the same order.
 *
 * Drills are only built for the user's own moves. A game whose
 * `userColor` is unknown gives no drills, and so does a game whose moves
 * cannot be replayed. A mistake that does not match the game (wrong colour,
 * wrong ply, a move or position that differs from the game) is skipped, and
 * so is any drill that `validateDrill` rejects.
 */
import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js'
import { DEFAULT_THRESHOLDS } from '../analysis/findMistakes'
import type { GameAnalysis, PositionEval } from '../analysis/types'
import { forcedMateFor, winChance } from '../analysis/winChance'
import { MIN_MATERIAL } from '../classify'
import { PIECE_VALUE, afterPass, matesInOne, seeMove, tryMove, winningCaptures } from '../classify/board'
import type { StoredGame } from '../game'
import type { PlayedMove } from '../position'
import type { LabelledMistake } from '../store'
import type {
  BoardColor,
  Drill,
  DrillKind,
  FindBetterMoveDrill,
  SafeOrBlunderDrill,
  SpotThreatDrill,
  Uci,
} from './types'

type Side = 'w' | 'b'

/** The stored fields of a mistake that the drill builders read. */
export type DrillMistake = LabelledMistake

export interface SafeOrBlunderOptions {
  /**
   * The largest loss of winning chance, from 0 to 1, that a move may have and
   * still be offered as a safe move. Default 0.02, well under the 0.05 at
   * which a move is flagged as an inaccuracy.
   */
  safeMaxLoss?: number
  /**
   * Safe moves to add for each blunder case, when the game has enough.
   * Default 1. Rounded down to a whole number. A negative number counts as 0
   * and a value that is not a finite number counts as the default.
   */
  safePerBlunder?: number
  /**
   * How many of the user's next moves must be free of mistakes and blunders
   * for a move to be offered as safe. Default `CALM_MOVES_AFTER` (2).
   * Rounded down. A negative number, or one that is not finite, counts as 0.
   */
  calmMovesAfter?: number
}

/** Default for `SafeOrBlunderOptions.safeMaxLoss`. */
export const SAFE_MAX_LOSS = 0.02

/**
 * Beyond this many centipawns for either side the winning chance curve is
 * flat, so a safe move is also checked for its raw centipawn drop.
 */
export const LOPSIDED_CP = 600

/** The largest centipawn drop a safe move may have in a lopsided position. */
export const SAFE_MAX_CP_DROP = 100

/**
 * A forced mate in at most this many moves of the mating side can count as
 * short: one a player is expected to find, and worth a drill even in a won
 * position. A mate in one always does, a longer one only when it starts
 * with a check.
 */
export const SHORT_MATE_MOVES = 2

/**
 * Of two mistakes of a game with the same best move, at most this many plies
 * apart, only one gives a drill: the one already practised, or else the first.
 */
export const SAME_ANSWER_PLIES = 8

/**
 * A move is not offered as a safe move when one of the user's next this many
 * moves is a mistake or a blunder: the position was about to get difficult.
 */
export const CALM_MOVES_AFTER = 2

/** The user's winning chance from which a position counts as clearly won. */
export const CLEARLY_WINNING = DEFAULT_THRESHOLDS.clearlyWinning

/** The user's winning chance below which a position counts as clearly lost. */
export const CLEARLY_LOST = 0.2

const UCI_PATTERN = /^[a-h][1-8][a-h][1-8][qrbn]?$/

const SIDE_OF: Record<BoardColor, Side> = { white: 'w', black: 'b' }

function other(side: Side): Side {
  return side === 'w' ? 'b' : 'w'
}

/** The UCI notation of a chess.js move. */
function uciOf(move: Move): Uci {
  return move.from + move.to + (move.promotion ?? '')
}

/** Loads a FEN, or returns undefined when chess.js does not accept it. */
function load(fen: string): Chess | undefined {
  try {
    return new Chess(fen)
  } catch {
    return undefined
  }
}

/**
 * Finds the legal move a UCI string stands for, without changing the
 * position. Returns undefined when the string is not a legal move. A pawn
 * move to the last rank needs its promotion piece.
 */
export function legalMove(chess: Chess, uci: string | undefined): Move | undefined {
  if (!uci || !UCI_PATTERN.test(uci)) return undefined
  const move = tryMove(chess, {
    from: uci.slice(0, 2) as Square,
    to: uci.slice(2, 4) as Square,
    promotion: (uci[4] as PieceSymbol | undefined) ?? undefined,
  })
  if (!move) return undefined
  chess.undo()
  // chess.js ignores a promotion piece on a move that does not promote.
  return uciOf(move) === uci ? move : undefined
}

/**
 * Like `legalMove`, but also accepts castling written as "king takes own
 * rook" (e1h1), which some engines and boards use. The move returned is the
 * normal king move (e1g1).
 */
export function engineMove(chess: Chess, uci: string | undefined): Move | undefined {
  const direct = legalMove(chess, uci)
  if (direct || !uci || !UCI_PATTERN.test(uci)) return direct
  const from = uci.slice(0, 2) as Square
  if (chess.get(from)?.type !== 'k' || from[0] !== 'e' || uci.length !== 4 || uci[3] !== from[1]) return undefined
  if (uci[2] === 'h') return legalMove(chess, `${from}g${from[1]}`)
  if (uci[2] === 'a') return legalMove(chess, `${from}c${from[1]}`)
  return undefined
}

/** What the builders know about one game: the user's side and the replayed moves. */
interface GameContext {
  gameId: string
  side: Side
  orientation: BoardColor
  moves: PlayedMove[]
}

/**
 * The moves of a game with the positions around them, like `movesFromSan`,
 * but taken from each move as it is made, so the game is gone through once.
 * Throws when a move is illegal or cannot be read.
 */
function replay(moves: string): PlayedMove[] {
  const chess = new Chess()
  const sans = moves.split(/\s+/).filter((san) => san !== '')
  return sans.map((san, ply) => {
    const move = chess.move(san, { strict: true })
    return { ply, fenBefore: move.before, fenAfter: move.after, san: move.san, uci: uciOf(move), color: move.color }
  })
}

/**
 * The game replayed, or undefined when no drills can be built from it. Every
 * drill starts from a flagged move of the user, so a game without one is not
 * even replayed.
 */
function contextOf(game: StoredGame, mistakes: readonly DrillMistake[]): GameContext | undefined {
  if (game.userColor === undefined) return undefined
  const side = SIDE_OF[game.userColor]
  if (!mistakes.some((mistake) => mistake.color === side)) return undefined
  let moves: PlayedMove[]
  try {
    moves = replay(game.moves)
  } catch {
    return undefined
  }
  return { gameId: game.id, side: SIDE_OF[game.userColor], orientation: game.userColor, moves }
}

/**
 * The user's mistakes that really are moves of this game, in ply order, at
 * most one per ply (the first one given wins).
 */
function userMistakes(context: GameContext, mistakes: readonly DrillMistake[]): DrillMistake[] {
  const byPly = new Map<number, DrillMistake>()
  for (const mistake of mistakes) {
    const move = context.moves[mistake.ply]
    if (!move || move.color !== context.side || mistake.color !== context.side) continue
    if (move.uci !== mistake.uci || move.fenBefore !== mistake.fenBefore || move.fenAfter !== mistake.fenAfter) {
      continue
    }
    if (!byPly.has(mistake.ply)) byPly.set(mistake.ply, mistake)
  }
  return [...byPly.values()].sort((a, b) => a.ply - b.ply)
}

/** For the builders: no drill has to be kept. */
const NONE: ReadonlySet<string> = new Set()

function drillId(kind: DrillKind, gameId: string, ply: number): string {
  return `${kind}:${gameId}:${ply}`
}

function valid<T extends Drill>(drills: T[]): T[] {
  return drills.filter((drill) => validateDrill(drill) === null)
}

/** Whether a move gives check or mate, by its notation. */
function givesCheck(move: Move): boolean {
  return move.san.endsWith('+') || move.san.endsWith('#')
}

/**
 * Whether the user missed a mate that is short enough to ask for: a mate in
 * one, or a mate in `SHORT_MATE_MOVES` (2) that starts with a check. `best`
 * is the best move in the position that was evaluated.
 */
function missedShortMate(evaluation: PositionEval, side: Side, best: Move): boolean {
  const mate = evaluation.mate
  if (mate === undefined || mate === 0 || (side === 'w' ? mate < 0 : mate > 0)) return false
  const moves = Math.abs(mate)
  return moves === 1 || (moves <= SHORT_MATE_MOVES && givesCheck(best))
}

/** See `findBetterMoveDrills` for the rule. */
function worthFinding(mistake: DrillMistake, side: Side, best: Move): boolean {
  const labels = mistake.labels
  if (mistake.severity === 'mistake') {
    // An unlabelled mistake is mostly a matter of taste between quiet moves.
    if (labels.length === 0) return false
  } else if (mistake.severity === 'blunder') {
    // Without a label only a forcing best move is something to look for.
    if (labels.length === 0 && best.captured === undefined && !givesCheck(best)) return false
  } else {
    return false
  }
  // Lost before the move: only walking into mate or dropping a piece is worth a drill.
  const lost = winChance(mistake.evalBefore, side, side) < CLEARLY_LOST
  if (lost && !labels.includes('allowed-mate') && !labels.includes('hung-piece')) return false
  // Still clearly winning after the move played: only a free capture or a short mate is.
  const stillWinning = winChance(mistake.evalAfter, side, other(side)) >= CLEARLY_WINNING
  return !stillWinning || labels.includes('missed-capture') || missedShortMate(mistake.evalBefore, side, best)
}

function findBetterMove(
  context: GameContext,
  mistakes: readonly DrillMistake[],
  keep: ReadonlySet<string> = NONE,
): FindBetterMoveDrill[] {
  const found: { drill: FindBetterMoveDrill; best: Move; kept: boolean }[] = []
  for (const mistake of userMistakes(context, mistakes)) {
    const before = load(mistake.fenBefore)
    const best = before && engineMove(before, mistake.bestMove)
    if (!best || uciOf(best) === mistake.uci) continue
    const id = drillId('find-better-move', context.gameId, mistake.ply)
    const kept = keep.has(id)
    if (!kept && !worthFinding(mistake, context.side, best)) continue
    const drill: FindBetterMoveDrill = {
      kind: 'find-better-move',
      id,
      gameId: context.gameId,
      ply: mistake.ply,
      orientation: context.orientation,
      labels: [...mistake.labels],
      fen: mistake.fenBefore,
      playedUci: mistake.uci,
      playedSan: mistake.san,
      bestUci: uciOf(best),
      evals: { before: mistake.evalBefore, after: mistake.evalAfter },
    }
    if (validateDrill(drill) === null) found.push({ drill, best, kept })
  }
  // The same kind of piece to the same square a few moves before or after
  // another drill of this game: the user kept missing one and the same idea,
  // and one drill covers it. That is the one already practised, if any, and
  // otherwise the first.
  const chosen = found.filter((each) => each.kept)
  for (const each of found) {
    if (each.kept) continue
    const repeated = chosen.some(
      (other) =>
        other.best.piece === each.best.piece &&
        other.best.to === each.best.to &&
        Math.abs(each.drill.ply - other.drill.ply) <= SAME_ANSWER_PLIES,
    )
    if (!repeated) chosen.push(each)
  }
  return chosen.map((each) => each.drill).sort((a, b) => a.ply - b.ply)
}

function byGainThenUci(a: { uci: Uci; gain: number }, b: { uci: Uci; gain: number }): number {
  return b.gain - a.gain || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0)
}

/** The mates in one of the side to move, in UCI order. */
function mateThreats(position: Chess): Uci[] {
  return matesInOne(position).map(uciOf).sort()
}

/**
 * The opponent's concrete threats in a position where the opponent is to
 * move. When there is a mate in one, the threats are the mates in one and
 * nothing else: next to a mate, winning a pawn or a piece is not the threat.
 * Otherwise they are the captures that win at least `MIN_MATERIAL` (2 pawns)
 * by `seeMove`, largest gain first and then in UCI order. This is the
 * classifier's rule for a missed threat, which never concerns a pawn. Every
 * such capture is listed, so that taking the same piece with another piece is
 * not marked wrong. An even trade or the win of a pawn is not a threat.
 */
export function concreteThreats(position: Chess): Uci[] {
  const mates = mateThreats(position)
  if (mates.length > 0) return mates
  const captures: { uci: Uci; gain: number }[] = []
  if (winningCaptures(position).some((capture) => capture.gain >= MIN_MATERIAL)) {
    for (const move of position.moves({ verbose: true })) {
      if (!move.captured) continue
      const gain = seeMove(position, move)
      if (gain >= MIN_MATERIAL) captures.push({ uci: uciOf(move), gain })
    }
  }
  return captures.sort(byGainThenUci).map((capture) => capture.uci)
}

function spotThreat(
  context: GameContext,
  mistakes: readonly DrillMistake[],
  keep: ReadonlySet<string> = NONE,
): SpotThreatDrill[] {
  const drills: SpotThreatDrill[] = []
  for (const mistake of userMistakes(context, mistakes)) {
    const id = drillId('spot-threat', context.gameId, mistake.ply)
    const kept = keep.has(id)
    if (!kept && !mistake.labels.includes('missed-threat') && !mistake.labels.includes('allowed-mate')) continue
    if (!load(mistake.fenBefore)) continue
    const passed = afterPass(mistake.fenBefore)
    if (!passed) continue
    // An allowed mate that is not also a missed threat is only a drill when
    // the mate was already there before the move. A kept drill asks about any
    // threat that is there: that depends on the board alone, not on the labels.
    const threats = kept || mistake.labels.includes('missed-threat') ? concreteThreats(passed) : mateThreats(passed)
    if (threats.length === 0) continue
    drills.push({
      kind: 'spot-threat',
      id,
      gameId: context.gameId,
      ply: mistake.ply,
      orientation: context.orientation,
      labels: [...mistake.labels],
      fen: mistake.fenBefore,
      threatFen: passed.fen(),
      threats,
    })
  }
  return valid(drills)
}

/**
 * The opponent's reply that punishes a flagged move, or undefined when none
 * can be named. In order: a mate in one when the move is labelled
 * `allowed-mate`; the winning capture with the largest gain when it is
 * labelled `hung-piece`; the engine's best reply from the analysis.
 */
function refutationOf(mistake: DrillMistake, analysis: GameAnalysis | undefined): Uci | undefined {
  const after = load(mistake.fenAfter)
  if (!after) return undefined
  if (mistake.labels.includes('allowed-mate')) {
    const mates = mateThreats(after)
    if (mates.length > 0) return mates[0]
  }
  if (mistake.labels.includes('hung-piece')) {
    const captures = winningCaptures(after)
      .map((capture) => ({ uci: uciOf(capture.move), gain: capture.gain }))
      .sort(byGainThenUci)
    if (captures.length > 0) return captures[0].uci
  }
  const best = engineMove(after, analysis?.evals[mistake.ply + 1]?.best)
  return best && uciOf(best)
}

/** A user's move that may be offered as a safe move, with what ranks it. */
interface SafeCandidate {
  move: PlayedMove
  /** 0: a capture onto an attacked square. 1: a quiet move onto one. 2: any other capture. */
  tier: number
  /** Value of the piece that moved, in pawns. */
  value: number
  /** Whether the move passes the costly checks on the board. */
  sound: () => boolean
}

function hasValue(evaluation: PositionEval | undefined): boolean {
  return evaluation !== undefined && (evaluation.cp !== undefined || evaluation.mate !== undefined)
}

/**
 * How many centipawns the mover lost, for a pair of evaluations of which at
 * least one is lopsided (beyond `LOPSIDED_CP` for either side). 0 when
 * neither is, or when either has no centipawn value.
 */
function cpDrop(before: PositionEval, after: PositionEval, side: Side): number {
  if (before.cp === undefined || after.cp === undefined) return 0
  if (Math.abs(before.cp) <= LOPSIDED_CP && Math.abs(after.cp) <= LOPSIDED_CP) return 0
  return side === 'w' ? before.cp - after.cp : after.cp - before.cp
}

/** The number of safe moves to add for each blunder case. */
function safePerBlunderOf(options: SafeOrBlunderOptions): number {
  const value = options.safePerBlunder
  if (value === undefined || !Number.isFinite(value)) return 1
  return Math.max(0, Math.floor(value))
}

/**
 * See `safeOrBlunderDrills` for the rule. With `keep` only the moves whose
 * drills are in it are looked at, and each has to be safe and nothing more:
 * the rules that pick the moves worth asking about do not count.
 */
function safeCandidates(
  context: GameContext,
  analysis: GameAnalysis,
  flaggedPlies: ReadonlySet<number>,
  badPlies: ReadonlySet<number>,
  maxLoss: number,
  calmMoves: number,
  keep?: ReadonlySet<string>,
): SafeCandidate[] {
  const kept = keep !== undefined
  const { moves, side } = context
  if (analysis.evals.length !== moves.length + 1) return []
  const opponent = other(side)
  const candidates: SafeCandidate[] = []
  // The last move of the game is left out: nothing was played against it.
  for (const move of moves.slice(0, -1)) {
    if (move.color !== side || flaggedPlies.has(move.ply)) continue
    if (keep && !keep.has(drillId('safe-or-blunder', context.gameId, move.ply))) continue
    const evalBefore = analysis.evals[move.ply]
    const evalAfter = analysis.evals[move.ply + 1]
    if (!hasValue(evalBefore) || !hasValue(evalAfter)) continue
    if (forcedMateFor(evalAfter, opponent) === opponent) continue
    const loss = winChance(evalBefore, side, side) - winChance(evalAfter, side, opponent)
    // Nothing was better than the engine's own move, however the evaluation moved.
    const best = kept ? engineMove(new Chess(move.fenBefore), evalBefore.best) : undefined
    const wasBest = best !== undefined && uciOf(best) === move.uci
    if (!wasBest) {
      if (kept ? loss >= DEFAULT_THRESHOLDS.inaccuracy : loss > maxLoss) continue
      if (cpDrop(evalBefore, evalAfter, side) > SAFE_MAX_CP_DROP) continue
    }

    // Trouble on one of the user's next moves: the position was not a calm one.
    let troubleAhead = false
    for (let step = 1; step <= calmMoves; step++) troubleAhead ||= badPlies.has(move.ply + 2 * step)
    if (troubleAhead && !kept) continue

    // What follows is cheap: one position each, one move, one square.
    const before = new Chess(move.fenBefore)
    // In check there was nothing to decide.
    if (before.inCheck() && !kept) continue
    const made = legalMove(before, move.uci)
    if (!made) continue
    const after = new Chess(move.fenAfter)
    const attacked = after.attackers(made.to, opponent).length > 0
    const capture = made.captured !== undefined
    if (!attacked && !capture && !kept) continue
    candidates.push({
      move,
      tier: attacked ? (capture ? 0 : 1) : 2,
      value: PIECE_VALUE[made.piece],
      // The rest lists every legal move of a position, which costs far more.
      // It is only asked of the candidates that are about to be taken.
      sound: () => {
        // With one legal move there was nothing to decide either.
        if (!kept && before.moves().length === 1) return false
        if (seeMove(before, made) < 0) return false
        if (after.isGameOver() || matesInOne(after).length > 0) return false
        // The move must not leave anything else to be won, whether it was
        // already hanging or not. The square the piece moved to is judged by
        // `seeMove` above, which counts what the move itself took; a plain
        // recapture there is a trade.
        return !winningCaptures(after).some((threat) => threat.square !== made.to)
      },
    })
  }
  return candidates.sort((a, b) => a.tier - b.tier || b.value - a.value || a.move.ply - b.move.ply)
}

function safeOrBlunder(
  context: GameContext,
  analysis: GameAnalysis | undefined,
  mistakes: readonly DrillMistake[],
  options: SafeOrBlunderOptions,
  keep: ReadonlySet<string> = NONE,
): SafeOrBlunderDrill[] {
  const base = { kind: 'safe-or-blunder' as const, gameId: context.gameId, orientation: context.orientation }
  const usable = analysis !== undefined && analysis.gameId === context.gameId ? analysis : undefined

  const blunders: SafeOrBlunderDrill[] = []
  for (const mistake of userMistakes(context, mistakes)) {
    const id = drillId('safe-or-blunder', context.gameId, mistake.ply)
    // In a lost position even dropping a piece can count as an inaccuracy only.
    if (mistake.severity === 'inaccuracy' && !keep.has(id)) continue
    if (!mistake.labels.includes('hung-piece') && !mistake.labels.includes('allowed-mate')) continue
    // A mate in one missed for a slower mate: whatever was left hanging, the win was still forced.
    if (forcedMateFor(mistake.evalAfter, other(context.side)) === context.side) continue
    const refutationUci = refutationOf(mistake, usable)
    if (!refutationUci) continue
    blunders.push({
      ...base,
      id,
      ply: mistake.ply,
      labels: [...mistake.labels],
      fen: mistake.fenBefore,
      candidateUci: mistake.uci,
      candidateSan: mistake.san,
      isBlunder: true,
      refutationUci,
      evals: { before: mistake.evalBefore, after: mistake.evalAfter },
    })
  }
  const validBlunders = valid(blunders)

  // A blunder that is only kept does not change how many safe moves go with the others.
  const plain = new Set(mistakes.filter((mistake) => mistake.severity === 'inaccuracy').map((mistake) => mistake.ply))
  const wanted = validBlunders.filter((drill) => !plain.has(drill.ply)).length * safePerBlunderOf(options)
  const safe: SafeOrBlunderDrill[] = []
  if (usable && (wanted > 0 || keep.size > 0)) {
    // Any flagged move is left out, whoever made it and whatever its severity.
    const flaggedPlies = new Set(mistakes.map((mistake) => mistake.ply))
    const badPlies = new Set(
      userMistakes(context, mistakes)
        .filter((mistake) => mistake.severity !== 'inaccuracy')
        .map((mistake) => mistake.ply),
    )
    const calm = options.calmMovesAfter ?? CALM_MOVES_AFTER
    const maxLoss = options.safeMaxLoss ?? SAFE_MAX_LOSS
    const calmMoves = Number.isFinite(calm) ? Math.max(0, Math.floor(calm)) : 0
    const candidates = (only?: ReadonlySet<string>) =>
      safeCandidates(context, usable, flaggedPlies, badPlies, maxLoss, calmMoves, only)
    const add = ({ move, sound }: SafeCandidate) => {
      if (!sound()) return
      const drill: SafeOrBlunderDrill = {
        ...base,
        id: drillId('safe-or-blunder', context.gameId, move.ply),
        ply: move.ply,
        labels: [],
        fen: move.fenBefore,
        candidateUci: move.uci,
        candidateSan: move.san,
        isBlunder: false,
        evals: { before: usable.evals[move.ply], after: usable.evals[move.ply + 1] },
      }
      if (validateDrill(drill) === null) safe.push(drill)
    }
    if (wanted > 0) {
      for (const candidate of candidates()) {
        if (safe.length === wanted) break
        add(candidate)
      }
    }
    const built = new Set(safe.map((drill) => drill.id))
    const missing = new Set([...keep].filter((id) => !built.has(id)))
    if (missing.size > 0) candidates(missing).forEach(add)
  }
  return [...validBlunders, ...safe].sort((a, b) => a.ply - b.ply)
}

/**
 * "Find the better move" drills, from the user's mistakes whose `bestMove` is
 * legal in the position before the mistake and differs from the move played.
 * A best move that an engine wrote as "king takes rook" castling is stored
 * as the normal king move. A mistake gives a drill when all of these hold:
 *
 * - It is a `mistake` with at least one label, or a `blunder` that has a
 *   label or whose best move is a capture or a check. Without a label the
 *   choice is mostly one between quiet moves, and an inaccuracy never gives
 *   a drill.
 * - The user was not already clearly lost before the move (a winning chance
 *   under `CLEARLY_LOST`, 0.2), unless the mistake is labelled `allowed-mate`
 *   or `hung-piece`: walking into mate or dropping a piece is worth a drill
 *   in any position.
 * - The user was not still clearly winning after the move played (a winning
 *   chance of `CLEARLY_WINNING`, 0.75, or more), unless the mistake is
 *   labelled `missed-capture`, or the evaluation before the move was a mate
 *   in one for the user, or a mate in two whose best move gives check. A
 *   slower or quieter win in a won position is not worth finding.
 * - No earlier drill of this game, at most `SAME_ANSWER_PLIES` (8) plies
 *   before it, has a best move by the same kind of piece to the same square.
 *   When one idea was missed several times in a row, only the first time is
 *   a drill.
 *
 * Returns the drills in ply order. Returns none when `game.userColor` is
 * unknown or the moves cannot be replayed.
 */
export function findBetterMoveDrills(game: StoredGame, mistakes: readonly DrillMistake[]): FindBetterMoveDrill[] {
  const context = contextOf(game, mistakes)
  return context ? findBetterMove(context, mistakes) : []
}

/**
 * "Spot the threat" drills: one for each of the user's mistakes, of any
 * severity, that is labelled `missed-threat` or `allowed-mate` and where the
 * opponent already had a concrete threat before the move. The threat is
 * looked for in the position before the mistake with the opponent to move,
 * as if the user had passed (`afterPass`).
 * - A mistake labelled `missed-threat` uses `concreteThreats`: the mates in
 *   one when there are any, otherwise the captures that win at least 2 pawns.
 * - A mistake labelled `allowed-mate` without `missed-threat` only counts
 *   mates in one. A capture there would have nothing to do with the mate.
 *
 * No drill is built when the user was in check (passing is not possible) or
 * when no such threat exists, for example when the mate that was allowed only
 * became possible through the move played.
 *
 * Returns the drills in ply order. Returns none when `game.userColor` is
 * unknown or the moves cannot be replayed.
 */
export function spotThreatDrills(game: StoredGame, mistakes: readonly DrillMistake[]): SpotThreatDrill[] {
  const context = contextOf(game, mistakes)
  return context ? spotThreat(context, mistakes) : []
}

/**
 * "Safe or blunder" drills, for the habit of checking a move before playing
 * it: the user is shown a move they played and says whether it was safe.
 *
 * Blunder cases (`isBlunder: true`): each of the user's mistakes of severity
 * `mistake` or `blunder` that is labelled `hung-piece` or `allowed-mate` and
 * has a refutation. Left out is a move after which the user still had a forced
 * mate: it missed a mate in one, but nothing refutes it. The refutation is the opponent's reply from the position
 * after the move, the first of these that exists:
 * 1. for `allowed-mate`, a mate in one (the first in UCI order);
 * 2. for `hung-piece`, the capture from `winningCaptures` with the largest
 *    gain (ties broken in UCI order);
 * 3. `analysis.evals[ply + 1].best`, when present and legal.
 * A mistake without any of these gives no drill.
 *
 * Safe cases (`isBlunder: false`, no labels): as many as there are blunder
 * cases (times `safePerBlunder`), or fewer when the game does not have
 * enough. Without them the answer would always be "blunder". A move of the
 * user qualifies when all of these hold:
 * - it is not in `mistakes` at any severity, and it is not the last move of
 *   the game;
 * - the analysis has an evaluation with a value before and after it, the
 *   user's winning chance fell by at most `safeMaxLoss` (0.02), and the
 *   opponent has no forced mate after it;
 * - when either evaluation is beyond 600 centipawns for one side, where the
 *   winning chance hardly moves, the user lost at most 100 centipawns;
 * - it loses no material by `seeMove`, it does not end the game, and the
 *   opponent has no mate in one after it;
 * - it leaves nothing else to be taken: after it the opponent has no capture
 *   that wins material (`winningCaptures`) on another square than the one
 *   moved to. It does not matter whether the piece was already hanging
 *   before the move: ignoring a threat is not safe either;
 * - it looks like it needs checking: it is a capture, or the piece lands on
 *   a square that an opponent piece attacks;
 * - there was something to decide: the user was not in check and had more
 *   than one legal move;
 * - the position stayed calm: neither of the user's next `calmMovesAfter`
 *   (2) moves is flagged as a mistake or a blunder.
 * The qualifying moves are ranked: captures onto an attacked square first,
 * then quiet moves onto an attacked square, then other captures; within a
 * group the more valuable moved piece first, then the earlier move. The top
 * ones are taken. Nothing is random.
 *
 * Safe cases need an analysis for this game with one evaluation per position.
 * Without one (or when `analysis` is undefined) only blunder cases are built.
 *
 * Returns the drills in ply order. Returns none when `game.userColor` is
 * unknown or the moves cannot be replayed.
 */
export function safeOrBlunderDrills(
  game: StoredGame,
  analysis: GameAnalysis | undefined,
  mistakes: readonly DrillMistake[],
  options: SafeOrBlunderOptions = {},
): SafeOrBlunderDrill[] {
  const context = contextOf(game, mistakes)
  return context ? safeOrBlunder(context, analysis, mistakes, options) : []
}

/**
 * Every drill that can be built from one analysed game: find the better
 * move, spot the threat, then safe or blunder, each in ply order. Ids are
 * `${kind}:${gameId}:${ply}` and are unique within the result. `orientation`
 * is the user's colour. Returns none when `game.userColor` is unknown or the
 * moves cannot be replayed.
 *
 * `keep` holds the ids of drills the user has practised. Such a drill is
 * built as long as its question can be asked and its answer is true, even
 * when the rules above would now pick another move or none:
 * - find the better move: the move is flagged, whatever its severity and
 *   labels, and the best move is known, legal and not the move played;
 * - spot the threat: the move is flagged and the opponent has a threat by
 *   `concreteThreats`;
 * - safe or blunder, for a blunder: the move is flagged, whatever its
 *   severity, and still has the label and the refutation that the drill needs;
 * - safe or blunder, for a safe move: it is not flagged, it was the engine's
 *   best move or its loss is under the threshold of an inaccuracy and, in a
 *   lopsided position, at most `SAFE_MAX_CP_DROP`, and it allows no mate and
 *   leaves nothing to be taken. Its rank, the number of safe moves, the calm
 *   afterwards and what there was to decide do not count.
 *
 * Kept drills come on top of the others, with one exception: when two moves
 * have the same answer (see `findBetterMoveDrills`), the kept one is built
 * and the other is left out.
 */
export function buildDrills(
  game: StoredGame,
  analysis: GameAnalysis | undefined,
  mistakes: readonly DrillMistake[],
  keep: ReadonlySet<string> = NONE,
): Drill[] {
  const context = contextOf(game, mistakes)
  if (!context) return []
  return [
    ...findBetterMove(context, mistakes, keep),
    ...spotThreat(context, mistakes, keep),
    ...safeOrBlunder(context, analysis, mistakes, {}, keep),
  ]
}

/** Why a position cannot be the start of a drill, or null when it can. */
function positionProblem(fen: string, orientation: BoardColor, ply: number): string | null {
  const chess = load(fen)
  if (!chess) return `fen is not a position: ${fen}`
  const side = SIDE_OF[orientation]
  if (side === undefined) return `orientation is not a colour: ${String(orientation)}`
  if (chess.turn() !== side) return 'the user is not to move in fen'
  const [king] = chess.findPiece({ type: 'k', color: other(side) })
  if (!king || chess.attackers(king, side).length > 0) return 'the side that is not to move is in check in fen'
  if (chess.isGameOver()) return 'the game is over in fen'
  if (!Number.isInteger(ply) || ply < 0) return `ply is not a move number: ${ply}`
  // Games start from the standard position, so White moves on even plies.
  if ((ply % 2 === 0) !== (side === 'w')) return 'ply does not belong to the user'
  return null
}

/**
 * Checks that a drill is consistent in itself. Returns null when it is, and
 * otherwise a short description of the first problem found.
 *
 * Checked for every drill: the id is `${kind}:${gameId}:${ply}`; `fen` is a
 * legal position that is not finished, with the user (`orientation`) to move;
 * and `ply` is one of that side's plies. Then, by kind:
 * - find-better-move: `playedUci` and `bestUci` are legal in `fen` and
 *   differ, and `playedSan` is the notation of `playedUci`;
 * - spot-threat: `threatFen` is `fen` with the opponent to move, and
 *   `threats` is not empty, has no repeats, and every move in it is legal in
 *   `threatFen`;
 * - safe-or-blunder: `candidateUci` is legal in `fen` and `candidateSan` is
 *   its notation; a blunder has a `refutationUci` that is legal after the
 *   candidate; a safe move has no refutation and no labels.
 */
export function validateDrill(drill: Drill): string | null {
  if (drill.id !== drillId(drill.kind, drill.gameId, drill.ply)) return `id does not match: ${drill.id}`
  const problem = positionProblem(drill.fen, drill.orientation, drill.ply)
  if (problem) return problem
  const chess = new Chess(drill.fen)

  if (drill.kind === 'find-better-move') {
    const played = legalMove(chess, drill.playedUci)
    if (!played) return `playedUci is not legal: ${drill.playedUci}`
    if (played.san !== drill.playedSan) return `playedSan does not match playedUci: ${drill.playedSan}`
    if (!legalMove(chess, drill.bestUci)) return `bestUci is not legal: ${drill.bestUci}`
    if (drill.bestUci === drill.playedUci) return 'bestUci is the move played'
    return null
  }

  if (drill.kind === 'spot-threat') {
    const passed = afterPass(drill.fen)
    if (!passed) return 'the user is in check, so there is no position to show the threat in'
    if (passed.fen() !== drill.threatFen) return 'threatFen is not fen with the opponent to move'
    if (drill.threats.length === 0) return 'threats is empty'
    if (new Set(drill.threats).size !== drill.threats.length) return 'threats has a repeated move'
    const illegal = drill.threats.find((uci) => !legalMove(passed, uci))
    return illegal === undefined ? null : `threat is not legal: ${illegal}`
  }

  const candidate = legalMove(chess, drill.candidateUci)
  if (!candidate) return `candidateUci is not legal: ${drill.candidateUci}`
  if (candidate.san !== drill.candidateSan) return `candidateSan does not match candidateUci: ${drill.candidateSan}`
  if (!drill.isBlunder) {
    if (drill.refutationUci !== undefined) return 'a safe move has a refutation'
    if (drill.labels.length > 0) return 'a safe move has labels'
    return null
  }
  if (drill.refutationUci === undefined) return 'a blunder has no refutation'
  const after = new Chess(candidate.after)
  return legalMove(after, drill.refutationUci) ? null : `refutationUci is not legal: ${drill.refutationUci}`
}
