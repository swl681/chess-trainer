/**
 * Finds the reply that a "safe or blunder" drill names for a blunder: "It
 * loses to Bxc4." Both halves of that sentence have to be true.
 */
import { Chess, type Move } from 'chess.js'
import type { PositionEval } from '../analysis/types'
import { forcedMateFor } from '../analysis/winChance'
import { MIN_MATERIAL } from '../classify'
import { matesInOne, opposite, seeMove, winningCaptures } from '../classify/board'
import type { Work } from '../slices'
import type { LabelledMistake } from '../store'
import {
  MIN_DROP,
  type Evidence,
  afterMove,
  balanceFor,
  cpFor,
  gainOf,
  holdsGain,
  lineKeeps,
  punish,
} from './explain'
import { engineMove, legalMove, uciOf } from './moves'
import type { Uci } from './types'

/** From this many centipawns behind on, the user stands worse, and not only less well than before. */
const WORSE = 100

/**
 * Above this many centipawns the user is still ahead, and the move does not
 * lose, even when a capture wins a piece.
 */
const AHEAD = 50

/** How far the evaluation may lie under and over the material that a capture wins, in centipawns. */
interface Margin {
  below: number
  above: number
}

/** Next to the engine's own reply, which is named when the capture does not pass. */
const SURE: Margin = { below: 100, above: 100 }

/** When the engine takes the same piece with another one. */
const SAME: Margin = { below: 200, above: 200 }

/** When the engine's reply is not known: the loss has to show, and a still better reply does no harm. */
const UNSURE: Margin = { below: 100, above: 400 }

/**
 * The opponent's reply that punishes a flagged move, or undefined when the
 * move does not lose to anything that can be named.
 *
 * 1. A mate in one, when the move is labelled `allowed-mate`.
 * 2. The capture that wins the most, when the move is labelled `hung-piece`,
 *    and it is the engine's reply or about as good (`asGood`). When the
 *    engine's reply is another winning capture, that one.
 * 3. The engine's reply, when it can be said what it does (`punish`).
 *
 * In 2 and 3 the move must really lose. After the engine's reply the user
 * stands worse (`WORSE`), or has lost the material at the end of the engine's
 * line. Another capture is named only when the user is not ahead (`AHEAD`). A
 * move that only gives away an advantage has no refutation.
 *
 * Without a line from the engine a capture must be shown on the board to win
 * the piece for good, and the evaluation must not speak against it.
 *
 * @param stored The stored evaluation of the position after the move. Without
 *   one only the value of `mistake.evalAfter` is used, not its reply.
 */
export function* findRefutation(mistake: LabelledMistake, stored: PositionEval | undefined): Work<Uci | undefined> {
  const before = new Chess(mistake.fenBefore)
  const move = legalMove(before, mistake.uci)
  if (!move) return undefined
  const after = new Chess(move.after)
  if (mistake.labels.includes('allowed-mate')) {
    const mates = matesInOne(after).map(uciOf).sort()
    if (mates.length > 0) return mates[0]
  }

  const value = stored ?? { cp: mistake.evalAfter.cp, mate: mistake.evalAfter.mate }
  const evidence = afterMove(move, value)
  const engine = engineMove(after, value.best)
  const captures = mistake.labels.includes('hung-piece') ? bestCaptures(after) : []
  // A line of one move says no more than the move itself.
  const line = engine && value.pv && value.pv.length > 1 ? value.pv : undefined
  if (!evidence || !engine || !line) {
    // With pieces to take on two squares nobody can say which is the right one.
    const pieces = captures.filter((capture) => seeMove(after, capture) >= MIN_MATERIAL)
    const alone = pieces.every((capture) => capture.to === pieces[0].to)
    const behind = !evidence || cpFor(value, move.color, evidence.toMove) <= -WORSE
    for (const capture of alone && behind ? pieces : []) {
      const shown = evidence
        ? yield* asGood(before, move, capture, evidence, UNSURE)
        : (yield* wonForGood(move, capture)) > 0
      if (shown) return uciOf(capture)
    }
    // A mate that the engine found needs no line.
    return engine && matesUser(evidence, move) ? uciOf(engine) : undefined
  }

  const best = mistake.evalBefore
  const drop = cpFor(best, move.color, move.color) - cpFor(value, move.color, evidence.toMove)
  const worse = cpFor(value, move.color, evidence.toMove) <= -WORSE && drop >= MIN_DROP
  const [first] = captures
  const ahead = cpFor(value, move.color, evidence.toMove) > AHEAD
  if (first && first.lan !== engine.lan && !ahead) {
    // Taking the same piece with another one, or something else that is worth as much.
    const same = first.to === engine.to && first.captured === engine.captured
    if (yield* asGood(before, move, first, evidence, same ? SAME : SURE)) return uciOf(first)
  }
  if (first && engine.captured && seeMove(after, engine) > 0) {
    if (worse) return uciOf(engine)
    const net = seeMove(after, engine) - gainOf(move)
    // The evaluation has to speak for the whole loss, or the user has something in return.
    const material = 100 * (balanceFor(before, engine.color) + net)
    const lost =
      net >= MIN_MATERIAL &&
      cpFor(value, engine.color, evidence.toMove) >= Math.max(0, material) &&
      (yield* lineKeeps(move.after, line, engine.color, -gainOf(move), net))
    return lost ? uciOf(engine) : undefined
  }
  const fault = yield* punish(before, move, { evidence, best, only: uciOf(engine) })
  return fault?.reply && worse ? uciOf(engine) : undefined
}

/** The captures that win something by the exchange on their square, the best first. */
function bestCaptures(after: Chess): Move[] {
  return winningCaptures(after)
    .sort((a, b) => b.gain - a.gain || (uciOf(a.move) < uciOf(b.move) ? -1 : 1))
    .map((capture) => capture.move)
}

/** Whether the engine sees a forced mate against the user, who has just moved. */
function matesUser(evidence: Evidence | undefined, move: Move): boolean {
  return evidence !== undefined && forcedMateFor(evidence.value, evidence.toMove) === opposite(move.color)
}

/**
 * What a capture is shown to win for good after a move of the user, in pawns,
 * less what the move itself took. 0 when that is under `MIN_MATERIAL`.
 */
function* wonForGood(move: Move, capture: Move): Work<number> {
  const position = new Chess(capture.after)
  const gained = gainOf(capture)
  for (let kept = gained; kept - gainOf(move) >= MIN_MATERIAL; kept--) {
    if (yield* holdsGain(position, gained, kept)) return kept - gainOf(move)
  }
  return 0
}

/**
 * Whether a capture is about as good as the best reply, whichever that is: it
 * wins material for good, and what it wins accounts for the evaluation, which
 * is the most that any reply can be worth. Lower than that, and something is
 * wrong with the capture; higher, and there is a better reply.
 *
 * @param margin How far the evaluation may lie from the material, in centipawns.
 */
function* asGood(before: Chess, move: Move, capture: Move, evidence: Evidence, margin: Margin): Work<boolean> {
  const net = yield* wonForGood(move, capture)
  if (net === 0) return false
  const material = 100 * (balanceFor(before, capture.color) + net)
  const value = cpFor(evidence.value, capture.color, evidence.toMove)
  return value >= material - margin.below && value <= material + margin.above
}
