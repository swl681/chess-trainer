import type { LichessGame } from '../lichess'

/** A Lichess game export with the given fields overridden. */
export function lichessGame(overrides: Partial<LichessGame> = {}): LichessGame {
  return {
    id: 'abcd1234',
    rated: true,
    variant: 'standard',
    speed: 'rapid',
    createdAt: 1_700_000_000_000,
    status: 'mate',
    players: {
      white: { user: { name: 'TestUser', id: 'testuser' }, rating: 830 },
      black: { user: { name: 'Opponent', id: 'opponent' }, rating: 845 },
    },
    winner: 'white',
    opening: { name: "Scholar's Mate" },
    moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#',
    clock: { initial: 600, increment: 0 },
    ...overrides,
  }
}

/** A fetch stand-in that answers with the given games as NDJSON. */
export function ndjsonFetch(games: LichessGame[], calls: string[] = []): typeof fetch {
  return async (input) => {
    calls.push(String(input))
    const body = games.map((game) => JSON.stringify(game)).join('\n') + '\n'
    return new Response(body, { status: 200 })
  }
}
