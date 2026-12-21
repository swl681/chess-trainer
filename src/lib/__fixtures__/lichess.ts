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

/**
 * A fetch stand-in that behaves like the Lichess export: it applies `since`,
 * `until`, `sort` and `max` to the account's games and sends newest first
 * unless asked otherwise.
 *
 * @param breakAfter End the download with a network error after this many games.
 */
export function lichessServer(account: LichessGame[], calls: string[] = [], breakAfter?: number): typeof fetch {
  return async (input) => {
    calls.push(String(input))
    const params = new URL(String(input)).searchParams
    const since = Number(params.get('since') ?? -Infinity)
    const until = Number(params.get('until') ?? Infinity)
    const ascending = params.get('sort') === 'dateAsc'
    const games = account
      .filter((game) => game.createdAt >= since && game.createdAt <= until)
      .sort((a, b) => (ascending ? a.createdAt - b.createdAt : b.createdAt - a.createdAt))
      .slice(0, Number(params.get('max') ?? Infinity))

    const sent = breakAfter === undefined ? games : games.slice(0, breakAfter)
    const body = new TextEncoder().encode(sent.map((game) => JSON.stringify(game) + '\n').join(''))
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body)
        if (breakAfter === undefined) controller.close()
      },
      pull(controller) {
        controller.error(new TypeError('connection lost'))
      },
    })
    return new Response(stream, { status: 200 })
  }
}
