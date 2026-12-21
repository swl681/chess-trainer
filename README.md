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

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
