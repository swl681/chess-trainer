import { EARLIEST_GAME, isOngoing, type LichessGame } from '../lichess'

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

/** The speeds that Lichess calls by the name of the variant when it is not standard chess. */
function perfType(game: LichessGame): string {
  return game.variant === 'standard' || game.variant === 'fromPosition' ? game.speed : game.variant
}

/** Minutes after its start that a quick game has its last move here. */
const QUICK_GAME_MS = 10 * 60 * 1000

/** The time of a game in the search of Lichess, see `lichessServer`. */
function searchTime(game: LichessGame): number {
  return (game as { lastMoveAt?: number }).lastMoveAt ?? game.createdAt + QUICK_GAME_MS
}

/**
 * A fetch stand-in that behaves like the Lichess export, as its API
 * documentation describes it. For the games of a user it applies `since`,
 * `until`, `sort`, `max`, `ongoing`, `finished`, `analysed` and `perfType`,
 * and sends newest first unless asked otherwise. As on the real server,
 * a game that began exactly at `since` is sent and one at `until` is not. For
 * a list of ids it sends the games it knows, ongoing ones included.
 *
 * A time before `EARLIEST_GAME` and more than 300 ids are errors, and so is a
 * request made before the answer to the last one was read or cancelled. Each
 * request takes a little time, and the games are looked up at the end of it.
 *
 * Requests with `analysed` or `perfType` are answered from a search on the
 * real server, whose time window is not exact at its edges. Here such a
 * window goes by the last move of a game and leaves out its first minute.
 *
 * @param account The games, read again for every request, so that a test can change them.
 * @param calls Receives the address of every request.
 * @param breakAfter End a download with a network error after this many games, when there are more.
 */
export function lichessServer(account: LichessGame[], calls: string[] = [], breakAfter?: number): typeof fetch {
  let open = false
  return async (input, init) => {
    calls.push(String(input))
    if (open) return new Response('', { status: 429 })
    open = true
    const answer = await respond(input, init).catch((error: unknown) => {
      open = false
      throw error
    })
    if (!answer.ok) open = false
    return answer
  }

  async function respond(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    await new Promise((resolve) => setTimeout(resolve, 2))
    const url = new URL(String(input))
    const params = url.searchParams
    let games: LichessGame[]
    if (url.pathname === '/api/games/export/_ids') {
      const ids = String(init?.body).split(',')
      if (init?.method !== 'POST' || ids.length > 300) return new Response('', { status: 400 })
      games = account.filter((game) => ids.includes(game.id))
    } else {
      const since = Number(params.get('since') ?? EARLIEST_GAME)
      const until = Number(params.get('until') ?? Infinity)
      if (!(since >= EARLIEST_GAME && until >= EARLIEST_GAME)) return new Response('', { status: 400 })
      const analysed = params.get('analysed')
      const perfs = params.get('perfType')?.split(',')
      const filtered = analysed !== null || perfs !== undefined
      games = account.filter(
        (game) =>
          (filtered
            ? game.createdAt >= since + 60_000 && searchTime(game) < until
            : game.createdAt >= since && game.createdAt < until) &&
          (isOngoing(game) ? params.get('ongoing') === 'true' : params.get('finished') !== 'false') &&
          (analysed === null || (analysed === 'true') === (game.analysis !== undefined)) &&
          (perfs === undefined || perfs.includes(perfType(game))),
      )
    }
    const ascending = params.get('sort') === 'dateAsc'
    games = games
      .sort((a, b) => (ascending ? a.createdAt - b.createdAt : b.createdAt - a.createdAt))
      .slice(0, Number(params.get('max') ?? Infinity))

    const breaks = breakAfter !== undefined && games.length > breakAfter
    const sent = breaks ? games.slice(0, breakAfter) : games
    const body = new TextEncoder().encode(sent.map((game) => JSON.stringify(game) + '\n').join(''))
    let sentBody = false
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (!sentBody) {
            sentBody = true
            if (body.length > 0) return controller.enqueue(body)
          }
          open = false
          if (breaks) controller.error(new TypeError('connection lost'))
          else controller.close()
        },
        cancel() {
          open = false
        },
      },
      // Nothing is sent before it is read.
      { highWaterMark: 0 },
    )
    return new Response(stream, { status: 200 })
  }
}
