import type { StoredGame } from '../lib/game'

const SHOWN = 100

function outcome(game: StoredGame): string {
  if (game.result === '1/2-1/2') return 'Draw'
  if (game.result === '*') return 'Unfinished'
  if (!game.userColor) return game.result
  const userWon = (game.result === '1-0') === (game.userColor === 'white')
  return userWon ? 'Win' : 'Loss'
}

function opponent(game: StoredGame): string {
  if (!game.userColor) return `${game.white.name} vs ${game.black.name}`
  const other = game.userColor === 'white' ? game.black : game.white
  return other.rating ? `${other.name} (${other.rating})` : other.name
}

function date(game: StoredGame): string {
  return game.playedAt ? new Date(game.playedAt).toLocaleDateString() : 'Unknown'
}

export function GameList({ games }: { games: StoredGame[] }) {
  if (games.length === 0) {
    return (
      <section className="panel" aria-labelledby="games-heading">
        <h2 id="games-heading">Your games</h2>
        <p>No games yet. Import some to get started.</p>
      </section>
    )
  }

  return (
    <section className="panel" aria-labelledby="games-heading">
      <h2 id="games-heading">Your games</h2>
      <p>
        {games.length.toLocaleString()} {games.length === 1 ? 'game' : 'games'} stored
        {games.length > SHOWN && `. Showing the latest ${SHOWN}`}.
      </p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Opponent</th>
              <th scope="col">Played as</th>
              <th scope="col">Result</th>
              <th scope="col">Speed</th>
            </tr>
          </thead>
          <tbody>
            {games.slice(0, SHOWN).map((game) => (
              <tr key={game.id}>
                <td>{date(game)}</td>
                <td>{opponent(game)}</td>
                <td>{game.userColor === 'white' ? 'White' : game.userColor === 'black' ? 'Black' : ''}</td>
                <td>{outcome(game)}</td>
                <td>{game.speed ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
