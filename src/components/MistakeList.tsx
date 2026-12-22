import { knownLabels, MISTAKE_LABELS } from '../lib/analysis/mistakeDetails'
import type { GamePhase, MistakeLabel, Severity } from '../lib/analysis/types'
import { numberedMove, sanFromUci } from '../lib/moveText'
import type { MistakePatterns, SeverityCounts, StoredMistake } from '../lib/store'

/** How many of the newest mistakes the list shows. */
export const MISTAKES_SHOWN = 50

const SEVERITIES: { severity: Severity; one: string; many: string }[] = [
  { severity: 'blunder', one: 'blunder', many: 'blunders' },
  { severity: 'mistake', one: 'mistake', many: 'mistakes' },
  { severity: 'inaccuracy', one: 'inaccuracy', many: 'inaccuracies' },
]

const SEVERITY_NAME: Record<Severity, string> = {
  blunder: 'Blunder',
  mistake: 'Mistake',
  inaccuracy: 'Inaccuracy',
}

const LABEL_NAME: Record<MistakeLabel, string> = {
  'hung-piece': 'Hung piece',
  'missed-capture': 'Missed capture',
  'missed-threat': 'Missed threat',
  'missed-mate': 'Missed mate',
  'allowed-mate': 'Allowed mate',
  'missed-fork': 'Missed fork',
  'missed-pin': 'Missed pin',
  'missed-skewer': 'Missed skewer',
  'missed-discovered-attack': 'Missed discovered attack',
}

/** Shown for a mistake that no rule could name. */
const OTHER = 'Other'

/** Shown instead, while mistakes are still being given their types. */
const PENDING = 'Not worked out yet'

const PHASES: GamePhase[] = ['opening', 'middlegame', 'endgame']

const PHASE_NAME: Record<GamePhase, string> = {
  opening: 'Opening',
  middlegame: 'Middlegame',
  endgame: 'Endgame',
}

/**
 * The kinds of mistake that occur, most frequent first. "Other" counts the
 * mistakes without a label and always comes last, because it names no habit
 * to work on.
 */
function labelCounts(patterns: MistakePatterns): { name: string; count: number }[] {
  const rows = MISTAKE_LABELS
    .map((label) => ({ name: LABEL_NAME[label], count: patterns.labels[label] ?? 0 }))
    // The sort is stable, so equal counts keep the order of the list above.
    .sort((a, b) => b.count - a.count)
  rows.push({ name: OTHER, count: patterns.unlabelled })
  return rows.filter((row) => row.count > 0)
}

/**
 * The kinds of a mistake in words. A label this version of the app does not
 * know (a newer version stored it) is left out, never shown as it is stored.
 * With nothing left, the mistake is "Other", or `none` when given.
 */
function labelText(labels: readonly string[], none: string = OTHER): string {
  const known = knownLabels(labels)
  return known.length === 0 ? none : known.map((label) => LABEL_NAME[label]).join(', ')
}

function date(playedAt: number): string {
  return playedAt ? new Date(playedAt).toLocaleDateString() : 'Unknown'
}

interface Props {
  /** The newest stored mistakes, newest first. */
  mistakes: StoredMistake[]
  /** Counts over all stored mistakes, not only the ones shown. */
  counts: SeverityCounts
  /** Counts by kind of mistake and by game phase, over all stored mistakes. */
  patterns: MistakePatterns
  /** How many games have been analysed. */
  analysed: number
  /**
   * Mistakes stored by an earlier version are still being given their types
   * and phases. Until that is done the type summary is not shown, because a
   * mistake without a type would wrongly count as "Other".
   */
  typesPending?: boolean
}

/** Summarises the stored mistakes by severity and lists the newest ones. */
export function MistakeList({ mistakes, counts, patterns, analysed, typesPending = false }: Props) {
  const total = counts.blunder + counts.mistake + counts.inaccuracy
  const kinds = labelCounts(patterns)
  const phases = PHASES.filter((phase) => patterns.phases[phase] > 0)

  return (
    <section className="panel" aria-labelledby="mistakes-heading">
      <h2 id="mistakes-heading">Your mistakes</h2>
      {total === 0 ? (
        <p>
          {analysed === 0
            ? 'Analyse your games to see your mistakes here.'
            : 'No mistakes found in the games analysed so far.'}
        </p>
      ) : (
        <>
          <ul className="counts" aria-label="Mistakes by severity">
            {SEVERITIES.map(({ severity, one, many }) => (
              <li key={severity} className={`severity-${severity}`}>
                <strong>{counts[severity].toLocaleString()}</strong> {counts[severity] === 1 ? one : many}
              </li>
            ))}
          </ul>
          <h3>What goes wrong most</h3>
          {/* The text never changes while it is shown, so it is announced once. */}
          <div role="status">{typesPending && <p>Working out mistake types…</p>}</div>
          {!typesPending && (
            <>
              <div className="patterns">
                <ol role="list" className="tally" aria-label="Mistakes by type, most frequent first">
                  {kinds.map(({ name, count }) => (
                    <li key={name}>
                      <span>{name}</span> <strong>{count.toLocaleString()}</strong>
                    </li>
                  ))}
                </ol>
                {phases.length > 0 && (
                  <ul role="list" className="tally" aria-label="Mistakes by game phase">
                    {phases.map((phase) => (
                      <li key={phase}>
                        <span>{PHASE_NAME[phase]}</span> <strong>{patterns.phases[phase].toLocaleString()}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <p className="hint">A mistake can be of more than one type.</p>
            </>
          )}
          <h3>Latest mistakes</h3>
          {total > mistakes.length && <p>Showing the latest {mistakes.length}.</p>}
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Move</th>
                  <th scope="col">Type</th>
                  <th scope="col">Best move</th>
                  <th scope="col">Severity</th>
                  <th scope="col">Phase</th>
                </tr>
              </thead>
              <tbody>
                {mistakes.map((mistake) => (
                  <tr key={mistake.id}>
                    <td>{date(mistake.playedAt)}</td>
                    <td>{numberedMove(mistake.ply, mistake.san)}</td>
                    <td>{labelText(mistake.labels, typesPending ? PENDING : OTHER)}</td>
                    <td>{mistake.bestMove ? sanFromUci(mistake.fenBefore, mistake.bestMove) : ''}</td>
                    <td className={`severity-${mistake.severity}`}>{SEVERITY_NAME[mistake.severity]}</td>
                    <td>{mistake.phase ? PHASE_NAME[mistake.phase] : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
