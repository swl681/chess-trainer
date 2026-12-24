import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { GameStore } from '../../lib/store'
import { OTHER_KEY, UNKNOWN_KEY, type DashboardStats, type HeadlineItem } from '../../lib/stats'
import type { View } from '../../lib/view'
import { BarList, SegmentBar, StatTiles, TrendChart, type StatTile } from '../charts'
import { ViewLink } from '../ViewTabs'
import { count, percent, rate, whole } from './format'
import { loadDashboardStats } from './loadStats'
import { createRefresher, type Refresher } from './refresher'

/** How many kinds of mistake the table under the trend chart follows. */
export const TREND_LABELS_SHOWN = 3
/** How many groups of games that table shows before it is asked for all of them: the latest ones. */
export const TREND_GROUPS_SHOWN = 6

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
  /** True while an analysis of the stored games is running, so the numbers are still growing. */
  analysing?: boolean
  /** Analysed games that are due to be analysed again. Until then the numbers rest on their earlier analysis. */
  outdated?: number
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
export function ProgressView({
  store,
  active,
  revision,
  typesPending = false,
  analysing = false,
  outdated = 0,
  refreshIntervalMs,
  onShowView,
}: Props) {
  const [stats, setStats] = useState<DashboardStats | null>(null)
  /** Whether the read behind `stats` began when every stored mistake had its type. */
  const [typesRead, setTypesRead] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  /** How often the user has asked for another try since the last read that worked. */
  const [retries, setRetries] = useState(0)
  const refresher = useRef<Refresher | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  /** The button that has the focus is about to go, so the heading gets it. */
  const focusHeading = useRef(false)

  // Up to date before the effects below can start a read.
  const pending = useRef(typesPending)
  useEffect(() => {
    pending.current = typesPending
  }, [typesPending])

  useEffect(() => {
    const created = createRefresher({
      load: async () => {
        const typed = !pending.current
        return { typed, stats: await loadDashboardStats(store) }
      },
      onResult: (result) => {
        focusHeading.current = retryButton.current !== null && document.activeElement === retryButton.current
        setStats(result.stats)
        setTypesRead(result.typed)
        setFailed(false)
        setRetries(0)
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
  // The numbers on the screen were read before the types were known, or may
  // have been, so they are read again without waiting for the interval.
  const waited = useRef(typesPending)
  useEffect(() => {
    if (waited.current && !typesPending) refresher.current?.refresh()
    waited.current = typesPending
  }, [typesPending])
  useEffect(() => {
    if (failed || !focusHeading.current) return
    focusHeading.current = false
    heading.current?.focus()
  }, [failed])
  const typesWait = typesPending || !typesRead

  const problem = failed && (
    <div role="alert" className="error progress-problem">
      <p>
        {retries === 0
          ? "Your numbers could not be read from this browser's storage."
          : busy
            ? 'Trying again...'
            : `Your numbers still cannot be read. Tried again ${count(retries, 'time', 'times')}. Reloading the page may help.`}
      </p>
      {/* Never disabled during a try: that would take the focus away. */}
      <button
        type="button"
        className="secondary small"
        ref={retryButton}
        onClick={() => {
          if (busy && retries > 0) return
          setRetries(retries + 1)
          refresher.current?.refresh()
        }}
      >
        Try again
      </button>
    </div>
  )

  if (!stats) {
    return (
      <div className="progress" aria-busy={busy}>
        <section className="panel" aria-labelledby="progress-heading">
          <h2 id="progress-heading" tabIndex={-1} ref={heading}>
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
          To fix it, type your name on {gamesLink} as it appears in the files and upload them again, or import the games
          with your Lichess username.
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
  } else if (games.analysed === 0 && analysing) {
    empty = (
      <p role="status">
        Analysis is running: {whole(games.stored - games.notAnalysed)} of {count(games.stored, 'game', 'games')} so
        far. Your numbers appear here as games are finished.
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
          <h2 id="progress-heading" tabIndex={-1} ref={heading}>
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
  const headline = stats.headline.filter((item) => !(typesWait && item.kind === 'top-label'))
  const trendItem = stats.headline.find((item) => item.kind === 'trend')

  return (
    <div className="progress" aria-busy={busy}>
      <section className="panel" aria-labelledby="progress-heading">
        <h2 id="progress-heading" tabIndex={-1} ref={heading}>
          Progress
        </h2>
        {problem}
        {/* The element stays, so that the line is announced when it appears. */}
        <div role="status">
          {analysing && games.notAnalysed > 0 && (
            <p className="progress-running">
              Analysis is running: {whole(games.stored - games.notAnalysed)} of {count(games.stored, 'game', 'games')}{' '}
              so far. These numbers will change.
            </p>
          )}
          {outdated > 0 && !(analysing && games.notAnalysed > 0) && (
            <p className="progress-running">
              {analysing ? (
                <>Your games are being checked again. These numbers can still change.</>
              ) : (
                <>
                  {count(outdated, 'game', 'games')} {outdated === 1 ? 'is' : 'are'} due to be checked again, so these
                  numbers can still change. Start the analysis on {gamesLink}.
                </>
              )}
            </p>
          )}
        </div>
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
              <div role="status">{typesWait && <p>Working out mistake types…</p>}</div>
              {!typesWait && (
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
                title="Blunders and mistakes by move number"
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
              {/* Without its phase a mistake would wrongly count as "Unknown". */}
              <div role="status">{typesWait && <p>Working out mistake types…</p>}</div>
              {!typesWait && (
                <SegmentBar
                  title="Blunders and mistakes by game phase"
                  headingLevel={3}
                  segments={stats.byPhase.rows.map((row) => ({ key: row.key, label: row.label, value: row.count }))}
                  valueLabel={whole}
                />
              )}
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

          <TrendPanel stats={stats} typesPending={typesWait} />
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

/** The tiles of "Key numbers". The two rates of the trend are shown only when the statistics give them. */
function keyTiles(stats: DashboardStats, trendItem: HeadlineItem | undefined): StatTile[] {
  const { overview } = stats
  const { games } = overview
  // The two rates as the statistics give them, and no verdict: a difference of one blunder is no trend.
  let change: string | undefined
  if (trendItem?.kind === 'trend') {
    const { groupSize } = trendItem
    change =
      groupSize === 1
        ? `${rate(trendItem.first)} in your first game, ${rate(trendItem.latest)} in your latest`
        : `${rate(trendItem.first)} in your first ${whole(groupSize)} games, ${rate(trendItem.latest)} in your latest ${whole(groupSize)}`
  }
  return [
    {
      key: 'games',
      label: 'Games analysed',
      value: whole(games.analysed),
      caption: games.stored > games.analysed ? `of ${whole(games.stored)} imported` : undefined,
    },
    { key: 'blunders-per-game', label: 'Blunders per game', value: rate(overview.blundersPerGame), caption: change },
    {
      key: 'games-with-blunder',
      label: 'Games with a blunder',
      value: `${whole(overview.gamesWithBlunder)} of ${whole(games.analysed)}`,
      caption: percent(overview.gamesWithBlunder, games.analysed),
    },
    {
      key: 'total',
      label: 'Blunders and mistakes',
      value: whole(overview.mistakesOrWorse),
      caption: `${count(overview.blunders, 'blunder', 'blunders')}, ${count(overview.mistakes, 'mistake', 'mistakes')}`,
    },
  ]
}

/**
 * "Over time": blunders per game across the groups of games, and the
 * commonest types per group. Shown from two full groups on, as the
 * statistics compare nothing before that. Until then a line and a table
 * would suggest a trend that the headline says cannot be told yet.
 */
function TrendPanel({ stats, typesPending }: { stats: DashboardStats; typesPending: boolean }) {
  const { trend } = stats
  const [allGroups, setAllGroups] = useState(false)
  const tableId = useId()
  const enough = trend.fullGroups >= 2
  const needed = trend.groupSize * 2
  const labels = trend.labels.filter((label) => label.key !== OTHER_KEY).slice(0, TREND_LABELS_SHOWN)
  const hidden = allGroups ? 0 : Math.max(0, trend.groups.length - TREND_GROUPS_SHOWN)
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
                <div className="table-scroll" id={tableId}>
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
                      {trend.groups.map(
                        (group, index) =>
                          index >= hidden && (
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
                          ),
                      )}
                    </tbody>
                  </table>
                </div>
                <p className="hint">
                  Blunders and mistakes of each type in each group of games.
                  {hidden > 0 && ` The latest ${whole(TREND_GROUPS_SHOWN)} of ${whole(trend.groups.length)} groups.`}
                </p>
                {/* One button that stays in place, so the focus stays on it. */}
                {trend.groups.length > TREND_GROUPS_SHOWN && (
                  <button
                    type="button"
                    className="secondary small trend-types-toggle"
                    aria-expanded={allGroups}
                    aria-controls={tableId}
                    onClick={() => setAllGroups(!allGroups)}
                  >
                    {allGroups ? `Show the latest ${whole(TREND_GROUPS_SHOWN)} groups` : 'Show all groups'}
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <p>
          Not enough games yet to show how this changes over time. That takes{' '}
          {count(needed, 'analysed game', 'analysed games')}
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
            <p className="progress-due">
              <strong>{whole(summary.due)}</strong> to review now, of your {count(summary.total, 'drill', 'drills')}.
            </p>
            <div className="progress-three">
              <StatTiles
                title={summary.total === 1 ? 'Your drill' : `Your ${whole(summary.total)} drills`}
                headingLevel={3}
                tiles={[
                  { key: 'new', label: 'New', value: whole(summary.new) },
                  { key: 'learning', label: 'Still being learned', value: whole(summary.learning) },
                  { key: 'mature', label: 'Well known', value: whole(summary.mature) },
                ]}
              />
            </div>
            <p className="hint">
              Every drill is in one of these three groups.{' '}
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
              max={100}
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
