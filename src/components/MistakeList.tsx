import type { MistakeLabel, Severity } from '../lib/analysis/types'
import { numberedMove, sanFromUci } from '../lib/moveText'
import type { SeverityCounts, StoredMistake } from '../lib/store'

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
}

/** Summarises the stored mistakes by severity and lists the newest ones. */
export function MistakeList({ mistakes, counts, analysed }: Props) {
  const total = counts.blunder + counts.mistake + counts.inaccuracy
  const labelled = mistakes.some((mistake) => mistake.labels.length > 0)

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
          {total > mistakes.length && <p>Showing the latest {mistakes.length}.</p>}
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Move</th>
                  <th scope="col">Best move</th>
                  <th scope="col">Severity</th>
                  {labelled && <th scope="col">Type</th>}
                </tr>
              </thead>
              <tbody>
                {mistakes.map((mistake) => (
                  <tr key={mistake.id}>
                    <td>{date(mistake.playedAt)}</td>
                    <td>{numberedMove(mistake.ply, mistake.san)}</td>
                    <td>{mistake.bestMove ? sanFromUci(mistake.fenBefore, mistake.bestMove) : ''}</td>
                    <td className={`severity-${mistake.severity}`}>{SEVERITY_NAME[mistake.severity]}</td>
                    {labelled && <td>{mistake.labels.map((label) => LABEL_NAME[label] ?? label).join(', ')}</td>}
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
