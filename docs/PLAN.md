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

Done since:

- What the imports have covered is remembered per player (setting
  `importStates`, `src/lib/importState.ts`): the time from the oldest to the
  newest game seen, and the games that were still being played. The stored
  games alone cannot say this, because variants leave nothing behind
  and a game between two stored players is stored for one of them. A saved
  time that cannot be true (before Lichess began, or in the future) is
  replaced by that of the stored games, on a restore and whenever it is read.
- Every import first asks Lichess for the ongoing games of the player
  (`ongoing=true&finished=false`). One that is over by a later import is
  fetched by its id, however long it took and also when it began before the
  time covered, which stays as it is. One that ended without being played is
  not stored. One that Lichess leaves out of its answer is forgotten when that
  happens in two imports. No window is downloaded twice for this. Games imported before this was kept get one look through all
  correspondence games since the oldest stored one.
- Going back in time (a first import, "Load older games") continues past
  variants and games stored for another player until the chosen number was
  added or an empty answer says that the history begins there. It looks
  through at most 2,000 games more than chosen (about 90 seconds), can be
  cancelled, and goes on from the oldest game seen.
- A Lichess analysis that was asked for after the import is taken over: the
  stored copy gets the evaluations and is due to be analysed again. Until
  then its mistakes and review cards stay as they are. After that the usual
  rule holds: a card keeps its progress while its question holds and is
  deleted, also when it was practised, once the new evaluations say
  otherwise. The import says so when it updated games. A copy with evaluations is never replaced.
  An import looks for them among the games of the last 30 days before the
  newest game seen (`analysed=true`, at most 200 games, about 10 seconds), and
  not at all when each of those games has an analysis. "Check for Lichess
  analysis" does it for all stored games.
- The result says how many games were added, updated and skipped, how many
  are still in progress and whether older games remain.
- An ordinary import makes 3 requests, 4 when a remembered game has ended.
  Simulated for 10 weeks with one correspondence game a week: 30 new games a
  week with 20 percent analysed cost 63 games sent instead of 30 (about 1.5
  seconds more), 400 new games with 30 percent analysed cost 590 instead of
  400 (about 8 seconds more).
- Seen on the real server and not in the API documentation: `until` leaves
  out a game that began at that very moment, and with `analysed` or
  `perfType` the time window is not exact at its edges. Requests with those
  filters therefore ask from a day earlier and without `until`. No request
  asks for a time before 1356998400070, which Lichess refuses. Reaching it
  is the start of the history.

Known limits:

- A Lichess analysis of a game older than 30 days, or beyond the 200 newest
  analysed games of that time, is found only with "Check for Lichess
  analysis". That downloads the analysed games again from the oldest stored
  one without an analysis, and starts over when it is cancelled.
- When two games of a player begin in the same millisecond and a download
  ends between them, the second one is not found. A player cannot start two
  games at once, so this was left as it is.
- The one look for correspondence games from earlier versions starts over too
  when it is interrupted.
- A game that was in progress when it was missed by an earlier version and is
  not a correspondence game is not found again. That needs a newer game to
  have ended first.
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
- The two engine files have the same name but for the ending
  (`build/engineFiles.ts`), so the script also finds the other file when it is
  not told its address.
- The page downloads the engine files itself and hands the WebAssembly file to
  the worker (`src/lib/engine/download.ts`), because a worker that cannot load
  it says nothing. A failed download is reported at once and names the
  connection. A slow one is only given up when nothing arrives for 30
  seconds. While it loads the screen says "Loading the chess engine...".
- The engine is downloaded only when a game needs it. If it fails it is
  restarted once for that game. The run stops with a message only when the
  engine cannot be started or a fresh engine does not work either.
- A game that is replaced by its Lichess copy on a later import is analysed
  again. With the same moves and side it keeps its mistakes and review
  progress until then, otherwise they are deleted.
- A game that is removed or replaced while it is analysed is not saved or
  counted: `saveAnalysis` reads the game again in its transaction.
- A mate in one that was not played is always a missed mate and at least a
  mistake, even when a slower mate remains. A longer mate counts as missed
  only when no forced mate is left. Lichess names no best move for a mate in
  one that became a slower mate, so the mating move is then taken from the
  board.
- The result of a game depends on that game alone. The engine is sent
  `ucinewgame` before each game, which clears its hash table (about 6 ms).
  Measured with 28 real games in Chromium, analysed in one order and in the
  reverse order: all evaluations and mistakes were identical. Without the
  command the evaluations of all 22 games searched by the engine differed.
- Every analysis records the rules it was made with
  (`src/lib/analysis/rules.ts`). When the rules change, games analysed
  earlier are due again: the Games screen says how many, and the Start button
  checks them after the games that have no analysis yet. Until its turn comes
  a game keeps its results and its drills, and Progress says that the numbers
  can still change. A game that failed gets one more try.
  A game that had a good analysis and cannot be checked again keeps it.

Known limits:

- Evaluation comments in uploaded PGN files are still not read, so uploaded
  games are always analysed with the engine.
- When Lichess left out the final position, a depth 10 evaluation is compared
  with a deeper Lichess one for the last move only, which can flag or clear
  that move wrongly.
- A game that cannot be analysed (its moves cannot be replayed, or the engine
  fails on it twice while a fresh engine still works) is stored as analysed
  with an error and skipped until the analysis rules change.
- Stored analyses are redone only when `ANALYSIS_RULES` is raised. There is no
  button to analyse a single game again.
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

Done:

- The app has two screens, "Games" and "Train", switched by links at the top.
  The screen is kept in the address (`#train`), so a reload stays on it. The
  Games screen is only hidden while Train is shown, so a running analysis
  goes on.
- Review cards follow the drills that the analysed games give
  (`src/lib/training/cardSync.ts`). A drill without a card gets a new card, a
  card without a drill is deleted, and no other card is touched. This runs in
  the background when Train opens, when an analysis run ends and when old
  mistakes got new labels, but not while a drill session is on the screen.
  Games that were gone through are remembered with the time of their
  analysis, their flagged moves and their cards, so a new analysis sends its
  game through again and a repeat reads only the keys of the stored records. A game
  whose drills cannot be built is counted and left alone, and a run that
  fails is reported on the Train screen with a button to try again.
- A run of the analysis leads on to the training: when it ends, and during the
  run as soon as a session would have at least 5 drills, "Start training" on the
  Games screen opens a session. For this the card sync also runs during an
  analysis, after every game until there are that many and then at most every 15
  seconds.
- A session has up to 10 drills: reviews first, the most overdue in front,
  then at most 5 new ones. Three places are kept for new drills even when
  more reviews are due, two from 30 due reviews on and one from 60 on. Places
  that one group cannot fill go to the other. Two drills on the same move of
  the same game never share a session, and a session takes at most two drills
  from one game.
- New drills come from the newest games first, counted in weeks back from
  today. Within a week the three kinds take turns, each starting at its newest
  game, so a kind that has run out does not bring in old games while recent
  drills still wait. Among the drills of one kind from one game, missed mates
  and then missed free captures come first. Games without a date come last.
- A new card records the date of its game (`playedAt`). A card made before
  that, also one from an older backup, gets the date from its game when a
  session is planned. The stored card is not rewritten for it.
- Not every flagged move becomes a "find the better move" drill. A mistake
  needs a label. A blunder needs a label or a best move that takes or gives
  check. In a position that was already lost (winning chance under 0.2) only
  a hung piece or an allowed mate gives a drill. In a position that stayed
  clearly won only a missed free capture does, or a missed mate in one, or a
  missed mate in two that starts with a check. And the same kind of piece to
  the same square again within 8 plies of an earlier drill of the game gives
  none.
- The engine that judges moves also forgets earlier searches before each
  verdict, so the same answer to the same drill always gets the same one.
- A missed mate in one after which a slower mate remains gives no "safe or
  blunder" drill, because nothing refutes the move.
- The reply that a blunder "loses to" has to be true
  (`src/lib/training/refutation.ts`). It is a mate in one, or the capture that
  wins the most when it is the engine's own reply or worth about as much, or
  else the engine's reply when its point can be explained. After it the user
  must stand worse, or have lost the material at the end of the engine's line
  and not be ahead any more. A move that only gives away most of an advantage
  gives no "safe or blunder" drill, only a "find the better move" one. Without
  a line from the engine a capture is named only when the board shows the loss
  and nothing else could be taken.
- A move is offered as a safe move only when the user was not in check, had
  more than one legal move, and made no mistake or blunder on the next two
  moves.
- The rules for building drills have a version number
  (`SYNC_VERSION`). Raising it makes the card sync go through every game
  again: cards of drills that no longer exist are deleted, the others keep
  their progress.
- A card that was practised is deleted only when its question no longer holds,
  never because of the rules that pick which drills are worth having. The card
  sync and the session both pass the ids of the practised cards to
  `buildDrills`, which builds those drills on top of the usual ones. When two
  moves have the same answer, the practised one is the one that stays. A better
  move or a threat needs a move that is still flagged, at any severity. A
  blunder needs its label and a refutation. A safe move must not be flagged,
  must lose less than an inaccuracy (and at most a pawn in a lopsided
  position, unless it was the best move) and must leave nothing to be taken.
- Find the better move: the user plays a move on the board. The best move, a
  mate and the move from the game are judged at once, any other move by the
  engine (depth 10), which is started the first time it is needed and kept
  for the session. A wrong move is taken back and shown as a red arrow next
  to the best move in green, and the user may still play on.
- Spot the threat: the board shows the position with the opponent to move,
  seen from the user's side, and the user plays the opponent's move.
- Safe or blunder: the move is drawn as an arrow and the user answers with
  one of two buttons. A blunder is then shown as played, with the reply that
  punishes it.
- After an answer the feedback gives the reason in one or two short sentences
  (`src/lib/training/explain.ts`): what goes wrong after the user's own wrong
  move or the move from the game, and what the better move does. A reply that
  punishes the user's move is drawn as a blue arrow. Nothing of it is shown
  before the answer.
- The reason does not use the stored labels. Each sentence is worked out on
  the board (captures, promotions and answers to check, anywhere on it; a
  claim that needs more than 150 positions is not made) and then held against
  the engine: the stored analysis for the game move and the best move, the
  search the judge has just made for any other. A reply is named only when it
  is the engine's own, and "wins" is said only when the material is still won
  at the end of the engine's line and the evaluation agrees. Without a line, as
  in an analysis from Lichess, it only says what a capture takes. No extra
  search is made.
- The game move is blamed only for what the move that was found avoids. When
  the best move forces mate, only that is said. A threat is only named when the
  user is not losing something first.
- When nothing can be said the text is "The engine prefers Nd2 to your game
  move a3.", or nothing beyond the verdict.
- The verdict never waits for the reason. The slow parts are worked out while
  the user is thinking, in stretches of about 10 ms and never while a finger is
  down (`src/lib/slices.ts`). A reason that is not ready within 10 ms follows
  the verdict and is announced on its own.
- Only the first answer to a drill counts. The card is saved as soon as that
  answer is judged, so closing the page in the middle of a session loses
  nothing. A new drill takes no answer for the first 400 ms, and the answer
  buttons and Next have places of their own in one row, so a double tap on
  Next does not answer the next drill.
- A session stays open while the user looks at the Games screen. An engine
  that fails on a move is replaced for the next move, and a drill whose move
  cannot be checked can be skipped without a change to its card.
- An answer is added to the card as it is stored at that moment, so an answer
  given in another tab during the session is kept.
- The Train screen says how many drills are due, new, still being learned and
  well known, that the newest games come first and that the new drills need
  not all be done. It also says what to do when there is nothing to train. After a
  session it shows how many were right, which kinds were missed and how many
  come back in 10 minutes.

Known limits:

- The reasons are as good as a search of depth 10. A deeper one sometimes
  finds that a piece said to be won or out of danger is lost again.
- About one in five "find the better move" drills has no reason: the best move
  is an even trade or a quiet move whose point is deeper. The reply to a wrong
  move is often not named, because the engine has a better one that cannot be
  put in a sentence.
- "Spot the threat" says what the threat takes, not that it wins it: no engine
  has looked at that position.
- A reload ends the session. The drills that were not answered stay due.
- One session of 10 a day cannot show 20 new drills a week and also keep up
  with their reviews: at 80 percent right, a drill asks for about a dozen
  answers in its first three months. A simulation of 90 days (60, 400 or 1500
  drills at the start, 20 new ones a week) showed 55 percent of the new
  drills within a week and at most about 80 reviews due at once. With three
  places always kept it was all of them, but more than 200 reviews due and
  still rising. With 10 new drills a week it is 85 percent. The rest wait
  behind the drills of newer games and may never come up. A second session a
  day makes room for more.
- Building the drills of one game takes about 14 ms on average and up to
  about 50 ms on a desktop computer (18 real games, measured in Node), and a
  phone is several times slower. The page gets a turn between two games, not
  within one.
- A game uploaded as PGN without a matching username has no known side and
  gives no drills. The upload says so. Uploading the file again with the
  right name sets the side, and so does importing the game by Lichess
  username. A side that is set wrongly is only put right by removing the
  games of that name.
- Which drills are built was tuned on the games of one player rated about
  830. The thresholds (0.2, 0.75, 8 plies, mate in two) are judgement, not
  measurement.
- A labelled mistake with a quiet best move still gives a drill. The labels
  are patterns, so some of these teach little.
- When there is a mate in one, only a move that mates is right. Next to a
  mate in two starting with a check, a move that keeps no forced mate at all
  is judged wrong even when it wins easily.
- The rule that leaves out an only move as a safe move is not tested on its
  own: in the test games an only move is always an answer to a check.
- The message after a wrong move names the best move, so "try again" is
  practice at playing it, not a second guess.
- Judging a move starts a second engine when an analysis is running at the
  same time. If the engine cannot be started the move is not counted.
- When another tab or a restored backup changes a game while its cards are
  being brought in step, the sync leaves that game for its next run.
- The counts on the Train screen are brought up to date when the next card
  falls due, not every minute.

### 6. Dashboard

- Mistakes by label, by game phase and by time control.
- Trend over time, per label.
- Done when: totals in the dashboard match the stored analysis in tests.

Done:

- Pure statistics in `src/lib/stats/` and small chart components without a
  charting library in `src/components/charts/`.
- A third view, Progress (`#progress`), after Games and Train
  (`src/components/dashboard/ProgressView.tsx`). Its panels, top to bottom:
  the headline findings, key numbers, what goes wrong most (by type), when it
  happens (move number, game phase, clock at the blunders), blunders per game
  by time control (left out with one time control), the trend over groups of
  10 analysed games with the three most common types per group (the latest
  six groups, all on request), and the state of the training. A footnote says which games are left out.
- Empty states: no games, no game analysed, no game that could be analysed,
  the side of the user unknown in every analysed game, and analysed games
  without a blunder or a mistake.
- Reading: `GameStore.readStatsRecords` reads games, mistakes and cards in
  one transaction and the analyses as keys only. The numbers are read when
  the view is opened and when the data changes while it is shown (import,
  analysis progress, backfill, card sync), at most once in 2 seconds, one
  read at a time, never while hidden (`src/components/dashboard/refresher.ts`).
- The Games view keeps the counts by severity and the latest mistakes and
  links to Progress for the tallies by type. Label names come from
  `src/lib/stats/labels.ts` everywhere.

- The screen states numbers and draws no conclusion from them. The blunder
  rate of the first and the latest games is given as two rates, without a
  better or worse verdict, arrow or colour. The chart and the table over
  time appear only from two full groups (20 dated analysed games); before
  that there is only a note with the number of games still needed.
- A running analysis is named at the top, because the numbers still change.
  A failed read can be tried again, and a repeated failure says so. While
  mistake types are worked out, the charts by type and by game phase wait, and
  they go on waiting until a read that began after that work has arrived.
- Titles say what a chart counts: blunders and mistakes, or blunders only.
- Training uses the words of the Train view: what is due stands apart from
  the three groups (new, still being learned, well known) that add up to
  all drills.

Known limits:

- Every refresh reads all games, mistakes and cards and counts them on the
  main thread. Fine for hundreds of games. With many thousands the read
  should move to a cursor over the few fields that are used.
- The table of types per group gives counts, not rates, so the last,
  incomplete group reads lower than a full one. It is marked "so far".
- A training answer saved in another tab shows up the next time Progress is
  opened, not while it is shown.

### 7. Your data

- Keep the training progress safe, and make mistakes in the import reversible.
- Done when: a backup restores into an empty browser with nothing lost, a
  damaged file changes nothing, and the games of a wrong username can go.

Done:

- A panel "Your data" on the Games view (`src/components/DataPanel.tsx`):
  save a backup, restore one, when the last one was made, and whose games are
  stored, each with "Remove". From 5 practised drills on it points out that
  there is no backup.
- The browser is asked to keep the data after an import, a restore and a
  training session, at most once a month (`src/lib/keepData.ts`).
- A backup is one JSON file with a format version (`src/lib/backup.ts`):
  games, analyses, mistakes, cards, the username, the version of the mistake
  labels, the import gaps and what the imports have covered. On a phone it
  goes to the share sheet, elsewhere it is downloaded.
- A restored file is untrusted: every record is checked field by field and
  copied before anything is written, and one bad record refuses the file. The
  same checks run when a backup is made, so every file made can be restored.
- Restoring merges in one transaction. The rules are at `GameStore.restore`:
  nothing on the device is lost, and for a card on both sides the one with
  more reviews is kept, then the later review. It waits for a card sync, and
  is not offered during an import, a training session or while mistake types
  are worked out.
- What the imports have covered is joined, with the unfinished games of both
  sides. A backup without it, from an earlier version, has the time of its
  games looked through again for correspondence games.
- When the imports of the two sides do not overlap in time, the span
  between them is remembered (setting `importGaps`, `src/lib/importGaps.ts`).
  An import fetches the new games first and then works on the gaps, as far as
  the chosen number of games allows. Each saved batch shortens a gap. One that
  cannot be fetched does not fail the import and is kept for the next one,
  unless Lichess calls the request invalid (HTTP 400).
- Removing a player deletes the games, analyses, mistakes and cards in one
  transaction, forgets what their imports have covered and clears the saved
  username when it is theirs. A Lichess game
  against another stored player, within the time that player's imports cover,
  is handed over to that player instead: it is the only copy, and no import
  would fetch it again. It loses its analysis and waits for a new one.

Known limits:

- The app cannot see whether a downloaded file was really kept. "Last
  backup" is when it was handed over.
- A backup is read and written as one piece of text. Many thousands of games
  can be too much for a phone.
- A new optional field on a stored record must be added to the shapes in
  `backup.ts`. The compiler asks for it.
- A restore in one tab while a drill of the same game is answered in another
  can lose one of the two results.

### 8. Phone screens, installing and offline use

- The app is usable on a phone upright and on its side, and with large text.
- It can be put on the home screen and works without a connection.
- Done when: checked in a browser at 390x844, 844x390, 740x360, 320x568 and
  1100x800, at normal size and with twice the text size, and when the update
  cases below were tried with two real builds.

Done, screens:

- On a short wide screen a drill has the board at the left, as high as the
  screen, and everything else in a column beside it. The column scrolls and the
  board stays. This is done in `src/index.css` alone, with `display: contents`
  on the boxes around the board. The class `training` on `main` marks an open
  drill.
- With the text at 200 percent nothing is wider than a 390 px screen: tabs and
  rows wrap, fields shrink, and tiles go to one column.
- Fields have at least 16 px text, because an iPhone zooms in on smaller ones.
  Buttons, fields, file choosers and tabs are at least 44 px high.
- `build.target` is Safari 15.4, so the styles use `min-width` and `max-width`
  and not the range syntax that iOS before 16.4 ignores.

Done, installing and offline use:

- `public/manifest.webmanifest`, the icons in `public/icons/` and the Apple tags
  in `index.html` let a phone put the app on its home screen. All addresses are
  relative, so this works in the subfolder. The PNG icons were rendered from
  `public/favicon.svg`: with round corners for `icon-*`, full squares for the
  maskable and the Apple one.
- The service worker is written by hand (`src/pwa/sw.js`). The build
  (`build/serviceWorker.ts`) puts in the version of the build and the SHA-256
  of every file, and marks the page with the same version. The page's side is
  `src/lib/appWorker.ts`. `npm run dev` has no service worker.
- What it keeps: one cache for each build with the page and all its files,
  filled as a whole during the install, and one cache with the engine files,
  filled 5 seconds after a start or when the engine is first used (only then if
  the browser asks to save data). Every file is checked against its hash. If one
  is missing or of another build the install fails, nothing of it stays, and
  the worker before it goes on. The next visit tries again. A file that got lost
  is fetched again by itself, and a failure there never costs what is kept.
- What it answers: a page load goes to the network, past the browser's cache,
  because GitHub Pages lets files be kept for 10 minutes. After 3 seconds, or
  when that fails, the kept page is used. The page from the network is never
  put into the cache, so a kept page always has the kept files of its own
  build. Files of the app come from the cache first. An error or a web page in
  place of such a file is asked for once more past the browser's cache, which
  could hold it for 10 minutes after the server is well again. Other origins, lichess.org
  above all, and other folders are not touched.
- Updates: with a connection every start shows the newest build at once, and
  its worker takes over without a question. An app that stays open looks for a
  new build at most once an hour when it comes to the front. Then "A new
  version is ready" with a Reload button appears, but not while a training
  session is open, and it says so when a reload would stop an import or an
  analysis. Nothing is ever reloaded unasked. The files of earlier builds are deleted
  when no other window is open that may need them.
- On an iPhone or iPad one line on the Games screen says how to add the app to
  the home screen, until it is closed. It also says to save a backup first,
  because the app there keeps its own data as far as is known.

The way out, if the service worker ever does harm: set the environment variable
`SERVICE_WORKER=remove` for the build step in `.github/workflows/deploy.yml` and
deploy. That build has a `sw.js` (`src/pwa/sw-remove.js`) that deletes the caches
and unregisters itself, and a page that registers none. Browsers fetch it at the
next visit. The games and the training are not touched. Keep that build online
for as long as people may still come back with the old worker. Never just delete
`sw.js`: some browsers would then go on with the old one.

Tried in Chromium with real builds in a subfolder and `max-age=600`: the change
from the version without a worker with stored games, a reload and a cold start
without a connection, an analysis and a drill with the engine without a
connection, a second build with the app open (also in two windows, and during a
drill) and closed, a missing file during the first and the second install, a slow
server, and the way out.

Known limits:

- A swipe that starts on a board that waits for a move does not scroll the
  page, because it could be a move. Upright on a small phone, scroll beside or
  below the board.
- Tables with many columns still scroll sideways inside their panel.
- Checked in Chromium only, not on a real iPhone. How Safari treats the update
  and the data of an app on the home screen is not verified.
- The first visit needs the connection for the whole page and until the engine is
  kept. A browser may delete all of it when space runs low.
- The change from the version without a service worker can show the old page for
  up to 10 minutes, from the browser's own cache.

## Open decisions

- **Hosting.** A workflow (`.github/workflows/deploy.yml`) publishes `main` to
  GitHub Pages on every push. The repository is public, which Pages needs on a
  free GitHub plan.

## Risks

- Engine analysis on a phone is slow. Mitigation: fixed shallow depth, reuse
  Lichess evaluations, analyze in the background and resume.
- The Lichess API rate limits anonymous requests. Mitigation: one request at a
  time, back off on HTTP 429, import incrementally.
- Tactic classification is heuristic and will mislabel some positions.
  Mitigation: start with the labels that can be decided exactly (hung piece,
  missed mate) and add the rest behind tests.
