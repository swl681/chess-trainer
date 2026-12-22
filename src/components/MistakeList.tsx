import { knownLabels } from '../lib/analysis/mistakeDetails'
import type { Severity } from '../lib/analysis/types'
import { numberedMove, sanFromUci } from '../lib/moveText'
import { MISTAKE_LABEL_NAMES, OTHER_LABEL, PHASE_NAMES } from '../lib/stats/labels'
import type { SeverityCounts, StoredMistake } from '../lib/store'
import type { View } from '../lib/view'
import { ViewLink } from './ViewTabs'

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

/** Shown instead, while mistakes are still being given their types. */
const PENDING = 'Not worked out yet'

/**
 * The kinds of a mistake in words. A label this version of the app does not
 * know (a newer version stored it) is left out, never shown as it is stored.
 * With nothing left, the mistake is "Other", or `none` when given.
 */
function labelText(labels: readonly string[], none: string = OTHER_LABEL): string {
  const known = knownLabels(labels)
  return known.length === 0 ? none : known.map((label) => MISTAKE_LABEL_NAMES[label]).join(', ')
}

function date(playedAt: number): string {
  return playedAt ? new Date(playedAt).toLocaleDateString() : 'Unknown'
}

interface Props {
  /** The newest stored mistakes, newest first. */
  mistakes: StoredMistake[]
  /** Counts over all stored mistakes, not only the ones shown. */
  counts: SeverityCounts
  /** How many games have been analysed. */
  analysed: number
  /**
   * Mistakes stored by an earlier version are still being given their types
   * and phases. Until that is done the table does not call a mistake
   * without a type "Other".
   */
  typesPending?: boolean
  /** Called when the user follows the link to the Progress screen. */
  onShowView: (view: View) => void
}

/**
 * Summarises the stored mistakes by severity and lists the newest ones. What
 * goes wrong most is on the Progress screen.
 */
export function MistakeList({ mistakes, counts, analysed, typesPending = false, onShowView }: Props) {
  const total = counts.blunder + counts.mistake + counts.inaccuracy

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
          <p>
            What goes wrong most, and when, is on{' '}
            <ViewLink view="progress" onChange={onShowView}>
              Progress
            </ViewLink>
            .
          </p>
          {/* The text never changes while it is shown, so it is announced once. */}
          <div role="status">{typesPending && <p>Working out mistake types…</p>}</div>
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
                    <td>{labelText(mistake.labels, typesPending ? PENDING : OTHER_LABEL)}</td>
                    <td>{mistake.bestMove ? sanFromUci(mistake.fenBefore, mistake.bestMove) : ''}</td>
                    <td className={`severity-${mistake.severity}`}>{SEVERITY_NAME[mistake.severity]}</td>
                    <td>{mistake.phase ? PHASE_NAMES[mistake.phase] : ''}</td>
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
