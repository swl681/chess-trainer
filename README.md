# chess-trainer

A personal chess training app. It imports your Lichess games, finds the moves
where you went wrong and turns those positions into drills.

The build plan is in [docs/PLAN.md](docs/PLAN.md).

## Development

Requires Node 22.

```bash
npm install
npm run dev
```

Checks, all of which run in CI:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## Hosting

Every push to `main` is published to GitHub Pages by the Deploy workflow, once
Pages is enabled for the repository (Settings, Pages, Source: GitHub Actions).

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).

## Third-party software

The app ships the [Stockfish](https://stockfishchess.org/) chess engine,
compiled to WebAssembly by the [stockfish.js](https://github.com/nmrugg/stockfish.js)
project (the single-threaded "lite" build). Stockfish and stockfish.js are
licensed under GPL-3.0. Their source code is available from the linked
projects.

The board is [chessground](https://github.com/lichess-org/chessground), the
chess board of Lichess, licensed under GPL-3.0-or-later. The app also ships
the brown board theme and the "cburnett" piece set (drawn by Colin M.L.
Burnett) that come with chessground.
