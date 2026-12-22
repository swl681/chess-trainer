# Chess Trainer: build plan

## Goal

A personal training app that imports your Lichess games, finds the moves where
you went wrong, and turns those positions into drills. The first version
targets the mistakes that decide most games below a 1000 rating: pieces left
undefended, missed captures, missed one-move threats and missed mates.

## Decisions

| Area | Choice | Reason |
|---|---|---|
| App type | Web app, installable on a phone home screen (PWA) | One codebase for phone and computer |
| Language and tools | TypeScript, React, Vite | Standard and well tested |
| Checks | oxlint, `tsc`, Vitest, all run in CI | Every branch is verified the same way |
| Chess rules | chess.js | Proven move generation and PGN parsing |
| Board | chessground (the Lichess board) | Touch friendly, well maintained |
| Engine | Stockfish compiled to WebAssembly, in a Web Worker | No server, no cost |
| Storage | IndexedDB in the browser | No accounts or backend; data stays on the device |
| License | GPL-3.0-or-later | Required by Stockfish and chessground |

Single-threaded Stockfish is used at first. The multi-threaded build needs
cross-origin isolation headers that some static hosts cannot set.

## Milestones

Each milestone is one branch. It merges only after lint, type check, tests and
build pass and the change has been reviewed.

### 1. Scaffold

- Project builds, lints, type checks and tests with one command each.
- CI runs all four on every pull request and on `main`.
- Done when: CI is green on an app shell that renders a title.

### 2. Import

- Fetch games by Lichess username from the public API
  (`https://lichess.org/api/games/user/{username}`, NDJSON). No token needed.
- Upload PGN files as an alternative.
- Store games in IndexedDB. A repeated import fetches only newer games, and
  older games can be loaded on request.
- An interrupted or cancelled import keeps what it downloaded, and the next
  import continues from there without leaving a gap.
- Only standard games from the normal starting position are stored.
- Done when: unit tests cover NDJSON parsing, PGN parsing, duplicate handling,
  the time windows, interrupted imports and API errors (unknown user, rate
  limit, offline), and a manual import of a real account shows the game list.

Known limits:

- A game that was still in progress during an import, and that started before
  a newer stored game, is not picked up later. In practice this affects
  correspondence games only.
- Clock and evaluation comments inside uploaded PGN files are not read yet.
  Games imported by username carry both.

### 3. Analysis

- Run each position through Stockfish at a fixed depth in a Web Worker.
- Record the evaluation before and after each of your moves and the engine's
  best move.
- Use the evaluations Lichess already provides when a game has them,
  including evaluation comments in uploaded PGN files.
- Flag a move when the win probability drops past a threshold, and always
  when a mate is missed or allowed.
- Analysis is resumable and shows progress.
- Done when: tests with known positions confirm that hung pieces and missed
  mates are flagged and quiet good moves are not.

Done:

- "Analyse games" works through the games that have no analysis yet, newest
  first, one at a time, with Stockfish at depth 10. Each game is saved as soon
  as it is finished, so stopping or closing the page loses only the game in
  progress and the next start continues with the rest.
- A game with a complete Lichess analysis is not searched again. Only its
  final position is searched when Lichess left it out.
- Flagged moves are stored one record each (database version 2, stores
  `analyses` and `mistakes`) and shown under "Your mistakes": counts by
  severity and the latest 50. Only your own moves are flagged when the app
  knows which side you played, otherwise both sides' moves.
- The engine is downloaded only when a game needs it. If it fails it is
  restarted once for that game. The run stops with a message only when the
  engine cannot be started or a fresh engine does not work either.
- A game that is replaced by its Lichess copy on a later import loses its old
  analysis and is analysed again.

Known limits:

- Evaluation comments in uploaded PGN files are still not read, so uploaded
  games are always analysed with the engine.
- When Lichess left out the final position, a depth 10 evaluation is compared
  with a deeper Lichess one for the last move only, which can flag or clear
  that move wrongly.
- A game that cannot be analysed (its moves cannot be replayed, or the engine
  fails on it twice while a fresh engine still works) is stored as analysed
  with an error and skipped for good.
- Stored analyses are not redone when the depth or the thresholds change, and
  there is no button to analyse a game again yet.
- Analysis runs only while the page is open, and two tabs analysing at the
  same time would do the same work twice.

### 4. Classification

Each flagged move gets one or more labels:

- hung piece (moved to, or left on, an attacked and undefended square)
- missed capture of a free piece
- missed opponent threat
- missed mate, allowed mate
- missed tactic (fork, pin, skewer, discovered attack)
- game phase (opening, middlegame, endgame) and clock time left

Done when: each label has tests with positions that must and must not match.

Done:

- Every flagged move is stored with its labels, its game phase and, when the
  game has clocks, the mover's time left in seconds. Hung piece, missed
  capture and missed threat are decided by counting the exchange on the
  square (a swing of at least 2 pawns, so a loose pawn does not count). The
  mate labels come from the engine. A missed tactic means the best move would
  have set up that pattern.
- The phase comes from the Lichess division when the game has one, otherwise
  from the material on the board.
- "Your mistakes" shows "What goes wrong most" (mistakes per type, most
  frequent first, and per phase) and the type and phase of each mistake. A
  mistake that no rule names counts as "Other".
- Mistakes stored before labels existed are worked out once on the next
  visit, without the engine. The same happens again whenever the rules get a
  new version number. Meanwhile the screen says so and shows no type summary.
  The work can be interrupted and continues where it stopped, and only one
  tab does it at a time.

Known limits:

- Tactic labels are geometric patterns. Nothing is calculated, so a fork or
  pin that does not actually win anything is labelled all the same.
- Exchanges are counted on one square only. Threats that need more than one
  capture square, or an in-between move, are not seen.
- Nothing except the mate labels is given when the mover was in check.
- Classifying takes tens of milliseconds per move and runs on the main
  thread, in slices of about 40 ms. The one-time update of a few thousand old
  mistakes takes a minute or two, longer in a hidden tab.
- A label stored by a newer version of the app is not shown by an older one.
  Such a mistake counts as "Other" when it has no label the older one knows.
- The clock is stored but not shown or counted yet.

### 5. Trainer

- Puzzle mode: your own position, find the better move.
- Threat drill: name the opponent's threat before you may move.
- Blunder check drill: pick a move, then confirm it is safe; the app shows the
  refutation when it is not.
- Spaced repetition: failed positions return sooner, solved ones later.
- Done when: scheduling logic is unit tested and each drill works by touch and
  by mouse.

### 6. Dashboard

- Mistakes by label, by game phase and by time control.
- Trend over time, per label.
- Done when: totals in the dashboard match the stored analysis in tests.

## Open decisions

- **Hosting.** GitHub Pages is free for public repositories only. This
  repository is private, so the choice is: make it public, use a paid GitHub
  plan, or deploy to another static host such as Cloudflare Pages.

## Risks

- Engine analysis on a phone is slow. Mitigation: fixed shallow depth, reuse
  Lichess evaluations, analyze in the background and resume.
- The Lichess API rate limits anonymous requests. Mitigation: one request at a
  time, back off on HTTP 429, import incrementally.
- Tactic classification is heuristic and will mislabel some positions.
  Mitigation: start with the labels that can be decided exactly (hung piece,
  missed mate) and add the rest behind tests.
