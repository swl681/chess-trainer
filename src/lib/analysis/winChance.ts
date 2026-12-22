import type { PositionEval } from './types'

type Side = 'w' | 'b'

/** Evaluations beyond this many centipawns are treated as this many. */
const MAX_CP = 1000

/** Slope of the Lichess winning chance curve. */
const CP_SLOPE = 0.00368208

/**
 * White's winning chance, from 0 to 1, for an evaluation in centipawns.
 *
 * This is the Lichess formula
 * `win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)`
 * divided by 100, with `cp` limited to the range -1000 to 1000.
 */
export function winChanceFromCp(cp: number): number {
  const clamped = Math.max(-MAX_CP, Math.min(MAX_CP, cp))
  return 0.5 + 0.5 * (2 / (1 + Math.exp(-CP_SLOPE * clamped)) - 1)
}

/**
 * The side that has a forced mate in a position, or `null` when neither has.
 *
 * `sideToMove` is the side to move in the evaluated position. It decides the
 * `mate: 0` case, where the side to move is already checkmated and the other
 * side has won.
 */
export function forcedMateFor(evaluation: PositionEval, sideToMove: Side): Side | null {
  if (evaluation.mate === undefined) return null
  if (evaluation.mate === 0) return sideToMove === 'w' ? 'b' : 'w'
  return evaluation.mate > 0 ? 'w' : 'b'
}

/**
 * The winning chance of `color`, from 0 to 1, in an evaluated position.
 *
 * A forced mate for `color` is 1 and a forced mate against it is 0. An
 * evaluation with neither a mate nor centipawns is a finished drawn game
 * (stalemate, for example) and counts as 0.5.
 *
 * `sideToMove` is the side to move in the evaluated position. It only matters
 * for `mate: 0`, but it is required so that case cannot be got wrong.
 */
export function winChance(evaluation: PositionEval, color: Side, sideToMove: Side): number {
  const mating = forcedMateFor(evaluation, sideToMove)
  if (mating !== null) return mating === color ? 1 : 0
  if (evaluation.cp === undefined) return 0.5
  const white = winChanceFromCp(evaluation.cp)
  return color === 'w' ? white : 1 - white
}
