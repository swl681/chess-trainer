// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { gameFromPgn, splitPgn } from './pgnFile'

const LICHESS_PGN = `[Event "Rated rapid game"]
[Site "https://lichess.org/abcd1234"]
[Date "2024.03.05"]
[White "TestUser"]
[Black "Opponent"]
[Result "1-0"]
[UTCDate "2024.03.05"]
[UTCTime "18:30:15"]
[WhiteElo "830"]
[BlackElo "845"]
[Variant "Standard"]
[Opening "Scholar's Mate"]

1. e4 { [%clk 0:10:00] } e5 { [%clk 0:10:00] } 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`

const OTHER_PGN = `[Event "Club night"]
[Site "Town hall"]
[Date "2023.11.??"]
[White "Smith, J"]
[Black "Jones, A"]
[Result "1/2-1/2"]
[WhiteElo "?"]

1. d4 d5 2. c4 e6 1/2-1/2`

describe('splitPgn', () => {
  it('splits a file into its games', () => {
    expect(splitPgn(`${LICHESS_PGN}\n\n\n${OTHER_PGN}\n`)).toEqual([LICHESS_PGN, OTHER_PGN])
  })

  it('handles Windows line endings and missing blank lines between games', () => {
    const text = `${LICHESS_PGN}\n${OTHER_PGN}`.replace(/\n/g, '\r\n')
    expect(splitPgn(text)).toHaveLength(2)
  })

  it('does not split on a clock comment that starts a line', () => {
    const wrapped = '[Event "x"]\n\n1. e4 {\n[%clk 0:10:00] } e5 *'
    expect(splitPgn(wrapped)).toHaveLength(1)
  })

  it('ignores a byte order mark at the start of the file', () => {
    expect(splitPgn(`\uFEFF${LICHESS_PGN}\n\n${OTHER_PGN}`)).toEqual([LICHESS_PGN, OTHER_PGN])
  })

  it('keeps a game that has tags but no moves apart from the next game', () => {
    const empty = '[Event "forfeit"]\n[Result "1-0"]'
    expect(splitPgn(`${empty}\n\n${OTHER_PGN}`)).toEqual([empty, OTHER_PGN])
  })

  it('splits games that have no tags', () => {
    expect(splitPgn('1. e4 e5 *\n\n1. d4 d5 1-0\n')).toEqual(['1. e4 e5 *', '1. d4 d5 1-0'])
  })

  it('keeps moves together when a blank line follows a line that is not the end of a game', () => {
    expect(splitPgn('[Event "x"]\n\n1. e4 e5\n\n2. Nf3 Nc6 *')).toHaveLength(1)
  })

  it('returns nothing for empty text', () => {
    expect(splitPgn('  \n\n')).toEqual([])
  })
})

describe('gameFromPgn', () => {
  it('reads a Lichess export and keeps its Lichess id', async () => {
    expect(gameFromPgn(LICHESS_PGN, 'testuser')).toEqual({
      kind: 'game',
      game: {
        id: 'abcd1234',
        source: 'pgn',
        userColor: 'white',
        white: { name: 'TestUser', rating: 830 },
        black: { name: 'Opponent', rating: 845 },
        result: '1-0',
        playedAt: Date.UTC(2024, 2, 5, 18, 30, 15),
        opening: "Scholar's Mate",
        moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#',
      },
    })
  })

  it('gives a game from elsewhere a stable id based on its content', async () => {
    const first = gameFromPgn(OTHER_PGN)
    const second = gameFromPgn(OTHER_PGN.replace('Club night', 'Renamed event'))
    if (first.kind !== 'game' || second.kind !== 'game') throw new Error('expected two games')

    expect(first.game.id).toMatch(/^pgn-[0-9a-f]{16}$/)
    expect(second.game.id).toBe(first.game.id)
    expect(first.game).toMatchObject({
      white: { name: 'Smith, J' },
      black: { name: 'Jones, A' },
      result: '1/2-1/2',
      playedAt: 0,
      moves: 'd4 d5 c4 e6',
    })
    expect(first.game.white.rating).toBeUndefined()
    expect(first.game.userColor).toBeUndefined()
  })

  it('gives different games different ids', async () => {
    const first = gameFromPgn(OTHER_PGN)
    const second = gameFromPgn(OTHER_PGN.replace('2. c4 e6', '2. c4 c6'))
    if (first.kind !== 'game' || second.kind !== 'game') throw new Error('expected two games')
    expect(second.game.id).not.toBe(first.game.id)
  })

  it.each([
    'https://lichess.org/abcd1234',
    'https://lichess.org/abcd1234/black',
    'https://lichess.org/abcd1234wxyz',
    'http://lichess.org/abcd1234/',
  ])('takes the Lichess id from %s', (site) => {
    const outcome = gameFromPgn(`[Site "${site}"]\n\n1. e4 e5 *`)
    expect(outcome.kind === 'game' && outcome.game.id).toBe('abcd1234')
  })

  it.each([
    'https://lichess.org/training/12345',
    'https://lichess.org/tournament/abc',
    'https://lichess.org/broadcast/x/y',
    'https://example.org/lichess.org/abcd1234',
  ])('does not treat %s as a Lichess game', (site) => {
    const outcome = gameFromPgn(`[Site "${site}"]\n\n1. e4 e5 *`)
    expect(outcome.kind === 'game' && outcome.game.id).toMatch(/^pgn-[0-9a-f]{16}$/)
  })

  it.each([
    ['a variant', '[Variant "Chess960"]\n\n1. e4 e5 *'],
    ['a custom start position', '[SetUp "1"]\n[FEN "8/P6k/8/8/8/8/7K/8 w - - 0 1"]\n\n1. a8=Q *'],
    ['a game without moves', '[Event "x"]\n\n*'],
  ])('skips %s', async (_label, pgn) => {
    expect(gameFromPgn(pgn)).toEqual({ kind: 'skipped' })
  })

  it('fails on a game with an illegal move', async () => {
    expect(gameFromPgn('[Event "x"]\n\n1. e4 e5 2. Ke3 *')).toEqual({ kind: 'failed' })
  })
})
