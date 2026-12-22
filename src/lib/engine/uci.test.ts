// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  evaluateCommands,
  isUsableInfo,
  parseBestMove,
  parseInfo,
  SearchCollector,
  sideToMove,
  toPositionEval,
} from './uci'

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const BLACK_TO_MOVE = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1'

describe('sideToMove', () => {
  it('reads the side to move', () => {
    expect(sideToMove(START)).toBe('w')
    expect(sideToMove(BLACK_TO_MOVE)).toBe('b')
  })

  it('accepts a FEN without the move counters', () => {
    expect(sideToMove('8/8/8/8/8/5k2/8/5K2 b - -')).toBe('b')
  })

  it('throws on text that is not a FEN', () => {
    expect(() => sideToMove('')).toThrow('Invalid FEN')
    expect(() => sideToMove('startpos')).toThrow('Invalid FEN')
    expect(() => sideToMove('8/8/8/8/8/8/8/8 x - - 0 1')).toThrow('Invalid FEN')
    expect(() => sideToMove('8/8/8 w - - 0 1')).toThrow('Invalid FEN')
  })
})

describe('evaluateCommands', () => {
  it('sets the position and starts a fixed-depth search', () => {
    expect(evaluateCommands(START, 12)).toEqual([`position fen ${START}`, 'go depth 12'])
  })

  it('trims the FEN so no command can span lines', () => {
    expect(evaluateCommands(`  ${START}\n`, 8)[0]).toBe(`position fen ${START}`)
  })

  it('rejects a depth that is not a positive whole number', () => {
    expect(() => evaluateCommands(START, 0)).toThrow('Invalid search depth')
    expect(() => evaluateCommands(START, -3)).toThrow('Invalid search depth')
    expect(() => evaluateCommands(START, 2.5)).toThrow('Invalid search depth')
    expect(() => evaluateCommands(START, Number.NaN)).toThrow('Invalid search depth')
  })

  it('rejects an invalid FEN', () => {
    expect(() => evaluateCommands('not a fen', 10)).toThrow('Invalid FEN')
  })
})

describe('parseInfo', () => {
  it('parses depth, centipawn score and pv', () => {
    const line =
      'info depth 10 seldepth 16 multipv 1 score cp 30 nodes 10556 nps 329875 hashfull 4 time 32 pv e2e4 c7c5 g1f3'
    expect(parseInfo(line)).toEqual({
      depth: 10,
      multipv: 1,
      cp: 30,
      pv: ['e2e4', 'c7c5', 'g1f3'],
    })
  })

  it('parses negative centipawn scores', () => {
    expect(parseInfo('info depth 8 score cp -913 pv a7a8')?.cp).toBe(-913)
  })

  it('parses mate scores, positive and negative', () => {
    expect(parseInfo('info depth 8 seldepth 2 multipv 1 score mate 1 nodes 219 pv f6g7')).toEqual({
      depth: 8,
      multipv: 1,
      mate: 1,
      pv: ['f6g7'],
    })
    expect(parseInfo('info depth 7 score mate -3 pv g8h8 f7g7')?.mate).toBe(-3)
  })

  it('parses the game over lines, which have no pv', () => {
    expect(parseInfo('info depth 0 score mate 0')).toEqual({ depth: 0, multipv: 1, mate: 0, pv: [] })
    expect(parseInfo('info depth 0 score cp 0')).toEqual({ depth: 0, multipv: 1, cp: 0, pv: [] })
  })

  it('marks lowerbound and upperbound scores', () => {
    const lower = parseInfo('info depth 18 multipv 1 score cp 31 lowerbound nodes 142813 pv e2e4 e7e5')
    expect(lower).toMatchObject({ cp: 31, bound: 'lower', pv: ['e2e4', 'e7e5'] })
    expect(parseInfo('info depth 18 score cp 12 upperbound pv e2e4')?.bound).toBe('upper')
    expect(parseInfo('info depth 18 score mate 4 lowerbound pv e2e4')?.bound).toBe('lower')
  })

  it('reads the multipv number and defaults it to 1', () => {
    expect(parseInfo('info depth 9 multipv 2 score cp 5 pv d2d4')?.multipv).toBe(2)
    expect(parseInfo('info depth 9 score cp 5 pv d2d4')?.multipv).toBe(1)
  })

  it('stops the pv at the next keyword', () => {
    expect(parseInfo('info depth 9 score cp 5 pv d2d4 d7d5 nodes 100 time 3')?.pv).toEqual([
      'd2d4',
      'd7d5',
    ])
  })

  it('skips the wdl numbers after the score', () => {
    const info = parseInfo('info depth 9 multipv 1 score cp 25 wdl 60 920 20 nodes 5 pv e2e4')
    expect(info).toEqual({ depth: 9, multipv: 1, cp: 25, pv: ['e2e4'] })
  })

  it('tolerates extra whitespace', () => {
    expect(parseInfo('  info  depth 3   score cp 7  pv  e2e4 \r')).toEqual({
      depth: 3,
      multipv: 1,
      cp: 7,
      pv: ['e2e4'],
    })
  })

  it('returns null for lines without a score', () => {
    expect(parseInfo('info string Network replica 1: depth 5 score cp 100')).toBeNull()
    expect(parseInfo('info depth 12 currmove e2e4 currmovenumber 1')).toBeNull()
    expect(parseInfo('info nodes 100 nps 5')).toBeNull()
  })

  it('returns null for a score that is not a number', () => {
    expect(parseInfo('info depth 5 score cp abc pv e2e4')).toBeNull()
  })

  it('returns null for lines that are not info lines', () => {
    expect(parseInfo('bestmove e2e4')).toBeNull()
    expect(parseInfo('uciok')).toBeNull()
    expect(parseInfo('')).toBeNull()
  })
})

describe('parseBestMove', () => {
  it('parses the move and the ponder move', () => {
    expect(parseBestMove('bestmove e2e4 ponder e7e5')).toEqual({ best: 'e2e4', ponder: 'e7e5' })
  })

  it('parses a move without a ponder move', () => {
    expect(parseBestMove('bestmove f6g7')).toEqual({ best: 'f6g7' })
  })

  it('parses promotions', () => {
    expect(parseBestMove('bestmove a7a8q')).toEqual({ best: 'a7a8q' })
  })

  it('has no move for bestmove (none)', () => {
    expect(parseBestMove('bestmove (none)')).toEqual({})
  })

  it('has no move for a null move or a bare bestmove', () => {
    expect(parseBestMove('bestmove 0000')).toEqual({})
    expect(parseBestMove('bestmove')).toEqual({})
  })

  it('returns null for other lines', () => {
    expect(parseBestMove('info depth 1 score cp 0 pv e2e4')).toBeNull()
    expect(parseBestMove('readyok')).toBeNull()
  })
})

describe('isUsableInfo', () => {
  it('accepts exact scores of the best line only', () => {
    expect(isUsableInfo({ depth: 5, multipv: 1, cp: 1, pv: [] })).toBe(true)
    expect(isUsableInfo({ depth: 5, multipv: 2, cp: 1, pv: [] })).toBe(false)
    expect(isUsableInfo({ depth: 5, multipv: 1, cp: 1, bound: 'lower', pv: [] })).toBe(false)
    expect(isUsableInfo({ depth: 5, multipv: 1, cp: 1, bound: 'upper', pv: [] })).toBe(false)
  })
})

describe('toPositionEval', () => {
  const pv = ['e2e4', 'e7e5']

  it('keeps the sign when White is to move', () => {
    expect(toPositionEval({ depth: 10, multipv: 1, cp: 30, pv }, { best: 'e2e4' }, 'w')).toEqual({
      cp: 30,
      best: 'e2e4',
      pv,
      depth: 10,
    })
  })

  it('flips the centipawn sign when Black is to move', () => {
    const result = toPositionEval({ depth: 10, multipv: 1, cp: 30, pv }, { best: 'e2e4' }, 'b')
    expect(result.cp).toBe(-30)
    expect(toPositionEval({ depth: 10, multipv: 1, cp: -850, pv }, { best: 'e2e4' }, 'b').cp).toBe(850)
  })

  it('flips the mate sign when Black is to move', () => {
    const info = { depth: 8, multipv: 1, mate: 1, pv: ['d8h4'] }
    expect(toPositionEval(info, { best: 'd8h4' }, 'b')).toEqual({
      mate: -1,
      best: 'd8h4',
      pv: ['d8h4'],
      depth: 8,
    })
    expect(toPositionEval({ ...info, mate: -2 }, { best: 'd8h4' }, 'b').mate).toBe(2)
    expect(toPositionEval({ ...info, mate: -2 }, { best: 'd8h4' }, 'w').mate).toBe(-2)
  })

  it('never reports cp together with mate', () => {
    const result = toPositionEval({ depth: 8, multipv: 1, mate: 3, pv }, { best: 'e2e4' }, 'w')
    expect(result).not.toHaveProperty('cp')
  })

  it('gives a zero score as plain 0 for Black, not -0', () => {
    const result = toPositionEval({ depth: 8, multipv: 1, cp: 0, pv }, { best: 'e2e4' }, 'b')
    expect(Object.is(result.cp, 0)).toBe(true)
  })

  it('reports checkmate as mate 0 without a best move, for either side', () => {
    const info = { depth: 0, multipv: 1, mate: 0, pv: [] }
    for (const turn of ['w', 'b'] as const) {
      const result = toPositionEval(info, {}, turn)
      expect(result).toEqual({ mate: 0, depth: 0 })
      expect(Object.is(result.mate, 0)).toBe(true)
    }
  })

  it('reports stalemate as cp 0 without a best move', () => {
    expect(toPositionEval({ depth: 0, multipv: 1, cp: 0, pv: [] }, {}, 'b')).toEqual({
      cp: 0,
      depth: 0,
    })
  })

  it('treats a missing move without any info as a drawn end', () => {
    expect(toPositionEval(undefined, {}, 'w')).toEqual({ cp: 0 })
  })

  it('returns only the move when no usable info arrived', () => {
    expect(toPositionEval(undefined, { best: 'e2e4' }, 'w')).toEqual({ best: 'e2e4' })
  })

  it('starts the pv with the best move even when the last info disagrees', () => {
    const result = toPositionEval({ depth: 9, multipv: 1, cp: 5, pv: ['d2d4', 'd7d5'] }, { best: 'e2e4' }, 'w')
    expect(result.pv).toEqual(['e2e4'])
  })
})

describe('SearchCollector', () => {
  it('returns the deepest exact evaluation when bestmove arrives', () => {
    const collector = new SearchCollector('w')
    expect(collector.push('info string NNUE evaluation using nn-61e7af4bb97d.nnue')).toBeNull()
    expect(collector.push('info depth 1 seldepth 2 multipv 1 score cp 17 nodes 20 pv e2e4')).toBeNull()
    expect(collector.push('info depth 2 seldepth 3 multipv 1 score cp 34 nodes 45 pv e2e4 e7e5')).toBeNull()
    expect(collector.push('bestmove e2e4 ponder e7e5')).toEqual({
      cp: 34,
      best: 'e2e4',
      pv: ['e2e4', 'e7e5'],
      depth: 2,
    })
  })

  it('ignores bound lines and lines other than the best one', () => {
    const collector = new SearchCollector('w')
    collector.push('info depth 5 multipv 1 score cp 20 pv d2d4 d7d5')
    collector.push('info depth 6 multipv 1 score cp 90 lowerbound pv d2d4')
    collector.push('info depth 6 multipv 1 score cp -40 upperbound pv g1f3')
    collector.push('info depth 6 multipv 2 score cp 11 pv c2c4')
    expect(collector.push('bestmove d2d4')).toEqual({
      cp: 20,
      best: 'd2d4',
      pv: ['d2d4', 'd7d5'],
      depth: 5,
    })
  })

  it('converts scores to the point of view of White', () => {
    const collector = new SearchCollector('b')
    collector.push('info depth 8 multipv 1 score cp 913 pv d8d1')
    expect(collector.push('bestmove d8d1')?.cp).toBe(-913)
  })

  it('handles a position where the side to move is checkmated', () => {
    const collector = new SearchCollector('w')
    collector.push('info depth 0 score mate 0')
    expect(collector.push('bestmove (none)')).toEqual({ mate: 0, depth: 0 })
  })

  it('handles a stalemate position', () => {
    const collector = new SearchCollector('b')
    collector.push('info depth 0 score cp 0')
    expect(collector.push('bestmove (none)')).toEqual({ cp: 0, depth: 0 })
  })
})
