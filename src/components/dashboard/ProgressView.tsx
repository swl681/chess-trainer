import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { GameStore } from '../../lib/store'
import { OTHER_KEY, UNKNOWN_KEY, type DashboardStats, type HeadlineItem } from '../../lib/stats'
import type { View } from '../../lib/view'
import { BarList, SegmentBar, StatTiles, TrendChart, type StatDirection, type StatTile } from '../charts'
import { ViewLink } from '../ViewTabs'
import { count, percent, rate, whole } from './format'
import { loadDashboardStats } from './loadStats'
import { createRefresher, type Refresher } from './refresher'

/** How many kinds of mistake the table under the trend chart follows. */
export const TREND_LABELS_SHOWN = 3

interface Props {
  store: GameStore
  /** False while another screen is shown and this one is only kept in place. */
  active: boolean
  /** Counts up whenever the stored games, mistakes or cards may have changed. */
  revision: number
  /**
   * Mistakes stored by an earlier version are still being given their types.
   * Until that is done nothing is said about types, because a mistake
   * without a type would wrongly count as "Other".
   */
  typesPending?: boolean
  /** The least time between two reads that follow a change, in milliseconds. Tests set 0. */
  refreshIntervalMs?: number
  /** Called when the user follows a link to another screen. */
  onShowView: (view: View) => void
}

/**
 * The Progress screen: what the stored games say about the user's blunders
 * and mistakes, and how the training is going. The numbers are read when
 * the screen is opened and again when the data behind them changes, never
 * while the screen is hidden.
 */
export function ProgressView({ store, active, revision, typesPending = false, refreshIntervalMs, onShowView }: Props) {
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const refresher = useRef<Refresher | null>(null)

  useEffect(() => {
    const created = createRefresher({
      load: () => loadDashboardStats(store),
      onResult: (result) => {
        setStats(result)
        setFailed(false)
      },
      onError: () => setFailed(true),
      onBusy: setBusy,
      intervalMs: refreshIntervalMs,
    })
    refresher.current = created
    return () => {
      created.dispose()
      refresher.current = null
    }
  }, [store, refreshIntervalMs])
  useEffect(() => {
    refresher.current?.setActive(active)
  }, [active, store, refreshIntervalMs])
  const seen = useRef(revision)
  useEffect(() => {
    if (seen.current === revision) return
    seen.current = revision
    refresher.current?.invalidate()
  }, [revision])

  const problem = failed && (
    <p role="alert" className="error">
      Your numbers could not be read from this browser's storage.
    </p>
  )

  if (!stats) {
    return (
      <div className="progress" aria-busy={busy}>
        <section className="panel" aria-labelledby="progress-heading">
          <h2 id="progress-heading" tabIndex={-1}>
            Progress
          </h2>
          {problem || <p role="status">Loading your numbers…</p>}
        </section>
      </div>
    )
  }

  const { overview } = stats
  const { games } = overview
  const gamesLink = <ViewLink view="games" onChange={onShowView}>Games</ViewLink>

  let empty: ReactNode = null
  if (games.stored === 0) {
    empty = <p>No games yet. Import some on {gamesLink} to see your progress here.</p>
  } else if (games.analysed === 0 && games.sideUnknown > 0) {
    empty = (
      <>
        <p>
          {games.sideUnknown === 1
            ? 'Your analysed game does not say which side you played, so your mistakes cannot be told from your opponent\u2019s.'
            : `Your ${whole(games.sideUnknown)} analysed games do not say which side you played, so your mistakes cannot be told from your opponents\u2019.`}
        </p>
        <p>
          Import your games with your Lichess username on {gamesLink}, or enter it there before you upload PGN files.
        </p>
      </>
    )
  } else if (games.analysed === 0 && games.notAnalysed === 0) {
    empty = (
      <p>
        {games.failed === 1
          ? 'Your game could not be analysed, so there is nothing to count yet.'
          : `None of your ${whole(games.failed)} games could be analysed, so there is nothing to count yet.`}{' '}
        Import more games on {gamesLink}.
      </p>
    )
  } else if (games.analysed === 0) {
    empty = (
      <p>
        {games.stored === 1
          ? 'Your game is not analysed yet.'
          : `None of your ${whole(games.stored)} games is analysed yet.`}{' '}
        Start the analysis on {gamesLink} to see your progress here.
      </p>
    )
  }

  if (empty) {
    return (
      <div className="progress" aria-busy={busy}>
        <section className="panel" aria-labelledby="progress-heading">
          <h2 id="progress-heading" tabIndex={-1}>
            Progress
          </h2>
          {problem}
          {empty}
        </section>
      </div>
    )
  }

  const clean = overview.mistakesOrWorse === 0
  const leftOut: string[] = []
  if (games.sideUnknown > 0) leftOut.push(`${count(games.sideUnknown, 'game', 'games')} where your side is not known`)
  if (games.failed > 0) leftOut.push(`${count(games.failed, 'game', 'games')} that could not be analysed`)
  const headline = stats.headline.filter((item) => !(typesPending && item.kind === 'top-label'))
  const trendItem = stats.headline.find((item) => item.kind === 'trend')
  const clockItem = stats.headline.find((item) => item.kind === 'clock')

  return (
    <div className="progress" aria-busy={busy}>
      <section className="panel" aria-labelledby="progress-heading">
        <h2 id="progress-heading" tabIndex={-1}>
          Progress
        </h2>
        {problem}
        {clean && (
          <p className="progress-clean">
            {games.analysed === 1
              ? 'No blunders or mistakes in your analysed game. Well played.'
              : `No blunders or mistakes in your ${whole(games.analysed)} analysed games. Well played.`}
          </p>
        )}
        <ul role="list" className="findings" aria-label="Main findings">
          {headline.map((item) => (
            <li key={item.kind} className={item.kind === 'not-enough-games' ? 'finding-note' : undefined}>
              {item.text}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" aria-labelledby="progress-numbers-heading">
        <h2 id="progress-numbers-heading">Key numbers</h2>
        <StatTiles title="Your analysed games in numbers" headingLevel={3} tiles={keyTiles(stats, trendItem)} />
      </section>

      {!clean && (
        <>
          <div className="progress-pair">
            <section className="panel" aria-labelledby="progress-types-heading">
              <h2 id="progress-types-heading">What goes wrong most</h2>
              {/* The text never changes while it is shown, so it is announced once. */}
              <div role="status">{typesPending && <p>Working out mistake types…</p>}</div>
              {!typesPending && (
                <>
                  <BarList
                    title="Blunders and mistakes by type"
                    hideTitle
                    headingLevel={3}
                    items={stats.byLabel.rows.map((row) => ({
                      key: row.key,
                      label: row.label,
                      value: row.count,
                      secondary: row.blunders,
                    }))}
                    total={stats.byLabel.total}
                    valueLabel={whole}
                    showSecondary
                    secondaryLabel={blundersText}
                  />
                  <p className="hint">
                    Share of your {count(stats.byLabel.total, 'blunder or mistake', 'blunders and mistakes')}. A move
                    can count under more than one type. Inaccuracies are not counted.
                  </p>
                </>
              )}
            </section>

            <section className="panel" aria-labelledby="progress-when-heading">
              <h2 id="progress-when-heading">When it happens</h2>
              <BarList
                title="By move number"
                headingLevel={3}
                items={stats.byMoveNumber.rows.map((row) => ({
                  key: row.key,
                  label: row.label,
                  value: row.count,
                  secondary: row.blunders,
                }))}
                total={stats.byMoveNumber.total}
                valueLabel={whole}
                showSecondary
                secondaryLabel={blundersText}
              />
              <SegmentBar
                title="By game phase"
                headingLevel={3}
                segments={stats.byPhase.rows.map((row) => ({ key: row.key, label: row.label, value: row.count }))}
                valueLabel={whole}
              />
              <SegmentBar
                title="Blunders by time left on the clock"
                headingLevel={3}
                segments={stats.byClock.rows.map((row) => ({
                  key: row.key,
                  label: row.key === UNKNOWN_KEY ? 'No clock recorded' : row.label,
                  value: row.blunders,
                }))}
                valueLabel={whole}
                emptyText="No blunders, so nothing to show here."
              />
              {clockItem && (
                <p className="hint">Most of your blunders came with plenty of time left. There was time to check.</p>
              )}
            </section>
          </div>

          {stats.bySpeed.rows.length > 1 && (
            <section className="panel" aria-labelledby="progress-speed-heading">
              <h2 id="progress-speed-heading">By time control</h2>
              <BarList
                title="Blunders per game by time control"
                hideTitle
                headingLevel={3}
                items={stats.bySpeed.rows.map((row) => ({
                  key: row.key,
                  label: row.label,
                  value: row.blundersPerGame,
                  note: `${count(row.blunders, 'blunder', 'blunders')} in ${count(row.games, 'game', 'games')}`,
                }))}
                valueLabel={(value) => `${rate(value)} per game`}
                emptyText="No blunders at any time control."
              />
            </section>
          )}

          <TrendPanel stats={stats} typesPending={typesPending} />
        </>
      )}

      <TrainingPanel stats={stats} onShowView={onShowView} />

      <p className="hint progress-footnote">
        Only your own moves in analysed games are counted.
        {leftOut.length > 0 && ` Left out: ${leftOut.join(' and ')}.`}
        {games.notAnalysed > 0 && ` Not analysed yet: ${count(games.notAnalysed, 'game', 'games')}.`}
      </p>
    </div>
  )
}

function blundersText(value: number): string {
  return count(value, 'blunder', 'blunders')
}

/** The tiles of "Key numbers". The change of the blunder rate is shown only when the statistics give one. */
function keyTiles(stats: DashboardStats, trendItem: HeadlineItem | undefined): StatTile[] {
  const { overview } = stats
  const { games } = overview
  let direction: StatDirection | undefined
  if (trendItem?.kind === 'trend') {
    const { groupSize } = trendItem
    const first = groupSize === 1 ? 'your first game' : `your first ${whole(groupSize)} games`
    const latest = groupSize === 1 ? 'your latest' : `your latest ${whole(groupSize)}`
    direction =
      trendItem.direction === 'flat'
        ? { trend: 'flat', tone: 'neutral', text: `About the same in ${first} and ${latest}` }
        : {
            trend: trendItem.direction,
            // Fewer blunders is the good direction.
            tone: trendItem.direction === 'down' ? 'better' : 'worse',
            text: `${trendItem.direction} from ${rate(trendItem.first)} in ${first} to ${rate(trendItem.latest)} in ${latest}`,
          }
  }
  return [
    {
      key: 'games',
      label: 'Games analysed',
      value: whole(games.analysed),
      caption: games.stored > games.analysed ? `of ${whole(games.stored)} imported` : undefined,
    },
    { key: 'blunders-per-game', label: 'Blunders per game', value: rate(overview.blundersPerGame), direction },
    {
      key: 'games-with-blunder',
      label: 'Games with a blunder',
      value: `${whole(overview.gamesWithBlunder)} of ${whole(games.analysed)}`,
      caption: percent(overview.shareOfGamesWithBlunder),
    },
    {
      key: 'total',
      label: 'Blunders and mistakes',
      value: whole(overview.mistakesOrWorse),
      caption: `${count(overview.blunders, 'blunder', 'blunders')}, ${count(overview.mistakes, 'mistake', 'mistakes')}`,
    },
  ]
}

/** "Over time": blunders per game across the groups of games, and the commonest types per group. */
function TrendPanel({ stats, typesPending }: { stats: DashboardStats; typesPending: boolean }) {
  const { trend } = stats
  const enough = trend.groups.length >= 2
  const needed = trend.groupSize + 1
  const labels = trend.labels.filter((label) => label.key !== OTHER_KEY).slice(0, TREND_LABELS_SHOWN)
  return (
    <section className="panel" aria-labelledby="progress-trend-heading">
      <h2 id="progress-trend-heading">Over time</h2>
      {enough ? (
        <>
          <p className="progress-lead">
            Your analysed games in the order you played them, in groups of {whole(trend.groupSize)}. Each point is one
            group.
          </p>
          <div className="progress-split">
            <div>
              <TrendChart
                title="Blunders per game over time"
                hideTitle
                headingLevel={3}
                yLabel="Blunders per game"
                xLabel="Games"
                points={trend.groups.map((group) => ({
                  key: group.key,
                  label: group.label,
                  value: group.blundersPerGame,
                  partial: group.partial,
                }))}
              />
            </div>
            {!typesPending && labels.length > 0 && (
              <div>
                <h3 id="progress-trend-types-heading">Most common types, per group</h3>
                <div className="table-scroll">
                  <table className="trend-types" aria-labelledby="progress-trend-types-heading">
                    <thead>
                      <tr>
                        <th scope="col">Games</th>
                        {labels.map((label) => (
                          <th key={label.key} scope="col">
                            {label.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {trend.groups.map((group, index) => (
                        <tr key={group.key}>
                          <th scope="row">
                            {group.firstGame === group.lastGame
                              ? whole(group.firstGame)
                              : `${whole(group.firstGame)} to ${whole(group.lastGame)}`}
                            {group.partial && ' (so far)'}
                          </th>
                          {labels.map((label) => (
                            <td key={label.key}>{whole(label.counts[index])}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="hint">Blunders and mistakes of each type in each group of games.</p>
              </div>
            )}
          </div>
        </>
      ) : (
        <p>
          Not enough games yet for a chart. It starts at {count(needed, 'analysed game', 'analysed games')}
          {trend.undatedGames > 0 && ' with a known date'}:{' '}
          {count(Math.max(0, needed - trend.games), 'more game', 'more games')} to go.
        </p>
      )}
      {trend.undatedGames > 0 && (
        <p className="hint">
          {trend.undatedGames === 1
            ? '1 game without a date is left out here.'
            : `${whole(trend.undatedGames)} games without a date are left out here.`}
        </p>
      )}
    </section>
  )
}

/** "Training": the state of the review cards and how often the first answer was right. */
function TrainingPanel({ stats, onShowView }: { stats: DashboardStats; onShowView: (view: View) => void }) {
  const { training } = stats
  const { summary } = training
  const trainLink = <ViewLink view="train" onChange={onShowView}>Train</ViewLink>
  return (
    <section className="panel" aria-labelledby="progress-training-heading">
      <h2 id="progress-training-heading">Training</h2>
      {summary.total === 0 ? (
        <p>No drills yet. Open {trainLink} to practise the positions where you went wrong.</p>
      ) : (
        <div className="progress-split">
          <div>
            <StatTiles
              title="Your drills"
              headingLevel={3}
              tiles={[
                { key: 'due', label: 'Due now', value: whole(summary.due), caption: 'Seen before, ready again' },
                { key: 'new', label: 'New', value: whole(summary.new), caption: 'Never answered' },
                { key: 'learning', label: 'Learning', value: whole(summary.learning), caption: 'Coming back soon' },
                { key: 'mature', label: 'Mature', value: whole(summary.mature), caption: 'Known for weeks' },
              ]}
            />
            <p className="hint">
              {training.reviewedLast7Days === 1
                ? '1 drill answered in the last 7 days.'
                : `${whole(training.reviewedLast7Days)} drills answered in the last 7 days.`}
            </p>
          </div>
          <div>
            <BarList
              title="Right at the first try"
              headingLevel={3}
              items={training.kinds
                .filter((kind) => kind.successRate !== undefined)
                .map((kind) => ({
                  key: kind.key,
                  label: kind.label,
                  value: Math.round((kind.successRate ?? 0) * 100),
                  note: `${whole(kind.answers - kind.lapses)} of ${count(kind.answers, 'answer', 'answers')}`,
                }))}
              valueLabel={(value) => `${whole(value)}%`}
              emptyText={
                training.answers > 0 ? 'No first try was right so far.' : 'Nothing answered yet. Start a session on Train.'
              }
            />
          </div>
        </div>
      )}
    </section>
  )
}
