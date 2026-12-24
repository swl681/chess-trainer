// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { lichessGame, ndjsonFetch } from './__fixtures__/lichess'
import { EARLIEST_GAME, fetchLichessGames, isValidUsername, LichessError, toStoredGame, type LichessGame } from './lichess'

const T = 1_700_000_000_000

async function collect(generator: AsyncGenerator<LichessGame>): Promise<LichessGame[]> {
  const games: LichessGame[] = []
  for await (const game of generator) games.push(game)
  return games
}

const statusFetch =
  (status: number): typeof fetch =>
  async () =>
    new Response('', { status })

describe('isValidUsername', () => {
  it.each(['ab', 'Test_User-1', 'a'.repeat(30)])('accepts %s', (name) => {
    expect(isValidUsername(name)).toBe(true)
  })

  it.each(['', 'a', 'a'.repeat(31), 'has space', 'a/b', '../x', '_ab'])('rejects %j', (name) => {
    expect(isValidUsername(name)).toBe(false)
  })
})

describe('fetchLichessGames', () => {
  it('requests NDJSON with clocks, evaluations, opening and division', async () => {
    const calls: string[] = []
    let accept: string | null = null
    const fetchImpl: typeof fetch = async (input, init) => {
      accept = new Headers(init?.headers).get('Accept')
      return ndjsonFetch([lichessGame()], calls)(input, init)
    }

    const games = await collect(fetchLichessGames('TestUser', { since: T + 5, until: T + 9, max: 100, fetchImpl }))

    expect(games).toHaveLength(1)
    expect(accept).toBe('application/x-ndjson')
    const url = new URL(calls[0])
    expect(url.origin + url.pathname).toBe('https://lichess.org/api/games/user/TestUser')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      clocks: 'true',
      evals: 'true',
      opening: 'true',
      division: 'true',
      since: String(T + 5),
      // Lichess leaves out a game that began at `until` itself.
      until: String(T + 10),
      max: '100',
    })
  })

  it('never asks for a time before Lichess began', async () => {
    const calls: string[] = []
    await collect(fetchLichessGames('TestUser', { since: 5, until: 9, fetchImpl: ndjsonFetch([], calls) }))
    const params = new URL(calls[0]).searchParams
    expect([params.get('since'), params.get('until')]).toEqual([String(EARLIEST_GAME), String(EARLIEST_GAME)])
  })

  it('leaves out the time window and limit when none is given', async () => {
    const calls: string[] = []
    await collect(fetchLichessGames('TestUser', { fetchImpl: ndjsonFetch([], calls) }))
    const params = new URL(calls[0]).searchParams
    expect(params.has('since')).toBe(false)
    expect(params.has('until')).toBe(false)
    expect(params.has('max')).toBe(false)
  })

  it('rejects an invalid username without making a request', async () => {
    let called = false
    const fetchImpl: typeof fetch = async () => {
      called = true
      return new Response('')
    }
    await expect(collect(fetchLichessGames('no/slash', { fetchImpl }))).rejects.toMatchObject({
      kind: 'invalid-username',
    })
    expect(called).toBe(false)
  })

  it.each([
    [404, 'not-found'],
    [429, 'rate-limited'],
    [500, 'server'],
  ])('reports HTTP %i as %s', async (status, kind) => {
    const error = await collect(fetchLichessGames('TestUser', { fetchImpl: statusFetch(status) })).catch((e) => e)
    expect(error).toBeInstanceOf(LichessError)
    expect(error.kind).toBe(kind)
  })

  it('reports a failed request as a network error', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    await expect(collect(fetchLichessGames('TestUser', { fetchImpl }))).rejects.toMatchObject({ kind: 'network' })
  })

  it('reports a download that breaks part way as a network error', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(lichessGame()) + '\n'))
          },
          pull(controller) {
            controller.error(new TypeError('network error'))
          },
        }),
      )
    const games: LichessGame[] = []
    const run = async () => {
      for await (const game of fetchLichessGames('TestUser', { fetchImpl })) games.push(game)
    }
    await expect(run()).rejects.toMatchObject({ kind: 'network' })
    expect(games).toHaveLength(1)
  })

  it('passes a cancellation through unchanged', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new DOMException('Aborted', 'AbortError')
    }
    await expect(collect(fetchLichessGames('TestUser', { fetchImpl }))).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

describe('toStoredGame', () => {
  it('converts a game and works out which side the user played', () => {
    expect(toStoredGame(lichessGame(), 'testUSER')).toEqual({
      id: 'abcd1234',
      source: 'lichess',
      importedFor: 'testuser',
      userColor: 'white',
      white: { name: 'TestUser', rating: 830 },
      black: { name: 'Opponent', rating: 845 },
      result: '1-0',
      playedAt: 1_700_000_000_000,
      speed: 'rapid',
      rated: true,
      opening: "Scholar's Mate",
      moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#',
      clock: { initial: 600, increment: 0 },
    })
  })

  it('marks the user as Black when they played Black', () => {
    const game = toStoredGame(lichessGame(), 'opponent')
    expect(game?.userColor).toBe('black')
  })

  it('keeps clocks, division and computer analysis when present', () => {
    const game = toStoredGame(
      lichessGame({
        clocks: [60000, 60000, 59800],
        division: { middle: 12, end: 40 },
        analysis: [{ eval: 23 }, { eval: -410, best: 'g8f6' }, { mate: 1 }],
      }),
      'testuser',
    )
    expect(game?.clocks).toEqual([60000, 60000, 59800])
    expect(game?.division).toEqual({ middle: 12, end: 40 })
    expect(game?.evals).toEqual([{ cp: 23 }, { cp: -410, best: 'g8f6' }, { mate: 1 }])
  })

  it.each([
    ['a Black win', { winner: 'black' as const }, '0-1'],
    ['a draw', { winner: undefined, status: 'draw' }, '1/2-1/2'],
    ['a stalemate', { winner: undefined, status: 'stalemate' }, '1/2-1/2'],
    ['an aborted game', { winner: undefined, status: 'aborted' }, '*'],
  ])('records %s', (_label, overrides, expected) => {
    expect(toStoredGame(lichessGame(overrides), 'testuser')?.result).toBe(expected)
  })

  it('names computer and anonymous opponents', () => {
    const game = toStoredGame(
      lichessGame({ players: { white: { aiLevel: 3 }, black: {} } }),
      'testuser',
    )
    expect(game?.white).toEqual({ name: 'Stockfish level 3' })
    expect(game?.black).toEqual({ name: 'Anonymous' })
    expect(game?.userColor).toBeUndefined()
  })

  it.each([
    ['a variant', { variant: 'chess960' }],
    ['a custom start position', { initialFen: '8/8/8/8/8/8/8/K1k5 w - - 0 1' }],
    ['a game without moves', { moves: '' }],
  ])('leaves out %s', (_label, overrides) => {
    expect(toStoredGame(lichessGame(overrides), 'testuser')).toBeNull()
  })
})
