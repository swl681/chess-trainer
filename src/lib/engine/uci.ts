import type { PositionEval } from '../analysis/types'

/**
 * UCI protocol logic for evaluating single positions. Pure functions and
 * plain data only, so it runs anywhere and is easy to test.
 */

/** One parsed `info` line that carries a score. */
export interface UciInfo {
  depth: number
  /** Which line this is when the engine reports several. 1 is the best line. */
  multipv: number
  /** Centipawns from the point of view of the side to move. */
  cp?: number
  /** Moves until mate from the point of view of the side to move. */
  mate?: number
  /** `lower` or `upper` when the score is only a bound, not an exact value. */
  bound?: 'lower' | 'upper'
  /** The expected line in UCI notation. Empty when the engine sent none. */
  pv: string[]
}

/** A parsed `bestmove` line. */
export interface UciBestMove {
  /** The chosen move in UCI notation. Absent for `bestmove (none)`. */
  best?: string
  /** The reply the engine expects, when it sent one. */
  ponder?: string
}

/** The side to move in a position. */
export type Turn = 'w' | 'b'

/** Info keywords that end the list of moves after `pv`. */
const INFO_KEYWORDS = new Set([
  'depth',
  'seldepth',
  'time',
  'nodes',
  'pv',
  'multipv',
  'score',
  'currmove',
  'currmovenumber',
  'hashfull',
  'nps',
  'tbhits',
  'sbhits',
  'cpuload',
  'string',
  'refutation',
  'currline',
  'wdl',
])

const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/

/**
 * Reads the side to move from a FEN. Throws on text that is clearly not a
 * FEN, so that a bad position never reaches the engine.
 */
export function sideToMove(fen: string): Turn {
  const fields = fen.trim().split(/\s+/)
  const turn = fields[1]
  if (fields[0].split('/').length !== 8 || (turn !== 'w' && turn !== 'b')) {
    throw new Error(`Invalid FEN: ${fen}`)
  }
  return turn
}

/** The commands that start a fixed-depth search of one position. */
export function evaluateCommands(fen: string, depth: number): string[] {
  if (!Number.isInteger(depth) || depth < 1) {
    throw new Error(`Invalid search depth: ${depth}`)
  }
  sideToMove(fen)
  return [`position fen ${fen.trim()}`, `go depth ${depth}`]
}

function toInteger(token: string | undefined): number | undefined {
  if (token === undefined || !/^-?\d+$/.test(token)) return undefined
  return Number(token)
}

/**
 * Parses an `info` line. Returns null for anything without a depth and a
 * score, such as `info string ...` or `info currmove ...` lines.
 */
export function parseInfo(line: string): UciInfo | null {
  const tokens = line.trim().split(/\s+/)
  if (tokens[0] !== 'info') return null

  let depth: number | undefined
  let multipv = 1
  let cp: number | undefined
  let mate: number | undefined
  let bound: UciInfo['bound']
  const pv: string[] = []

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === 'string') break
    if (token === 'depth') {
      depth = toInteger(tokens[++i])
    } else if (token === 'multipv') {
      multipv = toInteger(tokens[++i]) ?? 1
    } else if (token === 'score') {
      const kind = tokens[i + 1]
      const value = toInteger(tokens[i + 2])
      if (kind === 'cp') cp = value
      else if (kind === 'mate') mate = value
      i += 2
      if (tokens[i + 1] === 'lowerbound') {
        bound = 'lower'
        i++
      } else if (tokens[i + 1] === 'upperbound') {
        bound = 'upper'
        i++
      }
    } else if (token === 'pv') {
      while (i + 1 < tokens.length && !INFO_KEYWORDS.has(tokens[i + 1])) {
        pv.push(tokens[++i])
      }
    }
  }

  if (depth === undefined || (cp === undefined && mate === undefined)) return null
  const info: UciInfo = { depth, multipv, pv }
  if (mate !== undefined) info.mate = mate
  else info.cp = cp
  if (bound) info.bound = bound
  return info
}

/** Parses a `bestmove` line. Returns null when the line is something else. */
export function parseBestMove(line: string): UciBestMove | null {
  const tokens = line.trim().split(/\s+/)
  if (tokens[0] !== 'bestmove') return null
  const result: UciBestMove = {}
  if (tokens[1] !== undefined && UCI_MOVE.test(tokens[1])) result.best = tokens[1]
  if (tokens[2] === 'ponder' && tokens[3] !== undefined && UCI_MOVE.test(tokens[3])) {
    result.ponder = tokens[3]
  }
  return result
}

/**
 * Whether an info line should replace the evaluation collected so far. Bound
 * lines and lines other than the best one are skipped.
 */
export function isUsableInfo(info: UciInfo): boolean {
  return info.bound === undefined && info.multipv === 1
}

/** Avoids `-0`, which would be confusing in stored data and in tests. */
function flip(value: number, turn: Turn): number {
  if (value === 0) return 0
  return turn === 'w' ? value : -value
}

/**
 * Builds the final evaluation of a search, from White's point of view.
 *
 * @param info the last usable info line, if the engine sent one
 * @param bestMove the parsed `bestmove` line that ended the search
 * @param turn the side to move in the searched position
 */
export function toPositionEval(
  info: UciInfo | undefined,
  bestMove: UciBestMove,
  turn: Turn,
): PositionEval {
  const result: PositionEval = {}

  if (bestMove.best === undefined) {
    // No legal move: the game is over. The engine reports `mate 0` for
    // checkmate and `cp 0` for stalemate.
    if (info?.mate === 0) result.mate = 0
    else result.cp = 0
    if (info) result.depth = info.depth
    return result
  }

  result.best = bestMove.best
  if (!info) return result

  if (info.mate !== undefined) result.mate = flip(info.mate, turn)
  else if (info.cp !== undefined) result.cp = flip(info.cp, turn)
  result.depth = info.depth
  // A line that does not start with the chosen move would be misleading.
  result.pv = info.pv[0] === bestMove.best ? info.pv : [bestMove.best]
  return result
}

/**
 * Collects the output of one search. Feed it every line the engine prints;
 * it returns the evaluation once the `bestmove` line arrives.
 */
export class SearchCollector {
  private info: UciInfo | undefined
  private readonly turn: Turn

  constructor(turn: Turn) {
    this.turn = turn
  }

  /** Returns the evaluation when `line` ends the search, otherwise null. */
  push(line: string): PositionEval | null {
    const bestMove = parseBestMove(line)
    if (bestMove) return toPositionEval(this.info, bestMove, this.turn)
    const info = parseInfo(line)
    if (info && isUsableInfo(info)) this.info = info
    return null
  }
}
