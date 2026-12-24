import { useEffect, useRef, useState, type FormEvent } from 'react'
import { emptySummary, type ImportSummary } from '../lib/game'
import { importFromLichess, importFromPgn } from '../lib/importer'
import { isValidUsername, LichessError } from '../lib/lichess'
import { USERNAME_SETTING, type GameStore, type ImportedRange } from '../lib/store'

const LIMITS = [
  { value: '100', label: 'Latest 100 games' },
  { value: '500', label: 'Latest 500 games' },
  { value: '1000', label: 'Latest 1,000 games' },
  { value: 'all', label: 'All games' },
]

type Mode = 'latest' | 'older' | 'analysis'

type Status =
  | { kind: 'idle' }
  | { kind: 'running'; summary: ImportSummary | null; cancellable: boolean }
  | {
      kind: 'done'
      summary: ImportSummary
      cancelled: boolean
      /** What was asked of Lichess. Absent for an upload. */
      mode?: Mode
      /** The name typed for an upload. Absent for a download from Lichess. */
      uploadedAs?: string
    }
  | { kind: 'error'; message: string; summary: ImportSummary | null }

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}

/** What an import did and what is left to do. */
function describe(summary: ImportSummary, mode?: Mode): string {
  const parts: string[] = []
  if (mode === 'analysis') {
    if (!summary.updated) parts.push('No new Lichess analysis found.')
  } else if (mode === 'latest' && summary.added === 0 && !summary.older) {
    parts.push('No new games.')
  } else {
    parts.push(`Added ${plural(summary.added, 'game')}.`)
  }
  if (summary.updated) {
    const [game, them] = summary.updated === 1 ? ['game', 'it'] : ['games', 'them']
    parts.push(`Updated ${summary.updated.toLocaleString()} stored ${game} with more data from Lichess.`)
    parts.push(`The next analysis checks ${them} again and removes drills that no longer apply.`)
  }
  if (summary.duplicates) parts.push(`${plural(summary.duplicates, 'game')} already imported.`)
  if (summary.sidesSet) parts.push(`Your side is now known in ${plural(summary.sidesSet, 'game')}.`)
  if (summary.skipped) parts.push(`${plural(summary.skipped, 'game')} skipped (variants or no moves).`)
  if (summary.failed) parts.push(`${plural(summary.failed, 'game')} could not be read.`)
  if (summary.ongoing) {
    const one = summary.ongoing === 1
    parts.push(`${plural(summary.ongoing, 'game')} still in progress: ${one ? 'it is' : 'they are'} added once finished.`)
  }
  if (summary.gapLeft === 'more') parts.push('Some earlier games are still to be checked. Import again to go on.')
  if (summary.gapLeft === 'failed') {
    parts.push('Some earlier games could not be checked now. The next import tries again.')
  }
  if (summary.older === 'more') parts.push('There may be older games: use "Load older games" to get them.')
  if (summary.older === 'start') parts.push('You have reached the start of your Lichess history.')
  return parts.join(' ')
}

/** What a running import has done so far. */
function describeProgress(summary: ImportSummary): string {
  const parts = [`${plural(summary.added, 'game')} so far`]
  if (summary.updated) parts.push(`${summary.updated.toLocaleString()} updated`)
  if (summary.duplicates) parts.push(`${summary.duplicates.toLocaleString()} already imported`)
  if (summary.skipped) parts.push(`${summary.skipped.toLocaleString()} skipped`)
  return `Importing… ${parts.join(', ')}.`
}

/** Says that the side is not known in some uploaded games, and how to put it right. */
function sideWarning(count: number, name: string): string {
  const games = plural(count, 'game')
  const why = name
    ? `The name "${name}" matches neither player in ${games}, so the app does not know which side you played there.`
    : `No username was typed in, so the app does not know which side you played in ${games}.`
  return `${why} To get drills from ${count === 1 ? 'it' : 'them'}, type your name as it appears in the file and upload the file again.`
}

function isStorageFull(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'QuotaExceededError'
}

function errorMessage(error: unknown): string {
  if (error instanceof LichessError) return error.message
  if (isStorageFull(error)) return "This browser's storage is full, so no more games can be saved."
  return 'The import failed. Try again.'
}

interface Props {
  store: GameStore
  username: string
  onUsernameChange: (username: string) => void
  /** The time already imported for the current username, if any. */
  range: ImportedRange | null
  /** Called when an import ends and stored games may have changed. */
  onChange: () => void
  /** Called with whether an import is under way when that changes. */
  onRunning?: (running: boolean) => void
}

export function ImportPanel({ store, username, onUsernameChange, range, onChange, onRunning }: Props) {
  const [limit, setLimit] = useState('500')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const abort = useRef<AbortController | null>(null)
  const running = status.kind === 'running'
  const name = username.trim()

  useEffect(() => onRunning?.(running), [running, onRunning])

  async function runLichess(mode: Mode) {
    if (!isValidUsername(name)) {
      setStatus({ kind: 'error', message: 'Enter your Lichess username.', summary: null })
      return
    }
    const controller = new AbortController()
    abort.current = controller
    let latest: ImportSummary | null = null
    setStatus({ kind: 'running', summary: null, cancellable: true })
    try {
      await store.setSetting(USERNAME_SETTING, name)
      const summary = await importFromLichess({
        store,
        username: name,
        mode,
        max: limit === 'all' ? undefined : Number(limit),
        signal: controller.signal,
        onProgress: (progress) => {
          latest = progress
          setStatus({ kind: 'running', summary: progress, cancellable: true })
        },
      })
      setStatus({ kind: 'done', summary, cancelled: false, mode })
    } catch (error) {
      if (controller.signal.aborted) {
        setStatus({ kind: 'done', summary: latest ?? emptySummary(), cancelled: true, mode })
      } else {
        setStatus({ kind: 'error', message: errorMessage(error), summary: latest })
      }
    } finally {
      abort.current = null
      onChange()
    }
  }

  async function runPgn(files: FileList | null) {
    // Copied now: the caller clears the input, which empties the live list.
    const chosen = Array.from(files ?? [])
    if (chosen.length === 0) return
    setStatus({ kind: 'running', summary: null, cancellable: false })
    const total = emptySummary()
    try {
      // Remember the name, so the field is filled in on the next visit.
      if (name) await store.setSetting(USERNAME_SETTING, name)
      for (const file of chosen) {
        const summary = await importFromPgn(store, await file.text(), name || undefined)
        total.added += summary.added
        total.duplicates += summary.duplicates
        total.skipped += summary.skipped
        total.failed += summary.failed
        total.sidesSet = (total.sidesSet ?? 0) + (summary.sidesSet ?? 0)
        total.sideUnknown = (total.sideUnknown ?? 0) + (summary.sideUnknown ?? 0)
      }
      setStatus({ kind: 'done', summary: total, cancelled: false, uploadedAs: name })
    } catch (error) {
      const message = isStorageFull(error) ? errorMessage(error) : 'That file could not be read.'
      setStatus({ kind: 'error', message, summary: total })
    } finally {
      onChange()
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void runLichess('latest')
  }

  return (
    <section className="panel" aria-labelledby="import-heading">
      <h2 id="import-heading" tabIndex={-1}>Import games</h2>

      <form onSubmit={submit} className="import-form">
        <label>
          Lichess username
          <input
            type="text"
            value={username}
            onChange={(event) => onUsernameChange(event.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={running}
          />
        </label>
        <label>
          How many
          <select value={limit} onChange={(event) => setLimit(event.target.value)} disabled={running}>
            {LIMITS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button type="submit" disabled={running}>
            {range ? 'Import new games' : 'Import from Lichess'}
          </button>
          {range && (
            <button type="button" className="secondary" disabled={running} onClick={() => void runLichess('older')}>
              Load older games
            </button>
          )}
          {range && range.count > 0 && (
            <button type="button" className="secondary" disabled={running} onClick={() => void runLichess('analysis')}>
              Check for Lichess analysis
            </button>
          )}
          {status.kind === 'running' && status.cancellable && (
            <button type="button" className="secondary" onClick={() => abort.current?.abort()}>
              Cancel
            </button>
          )}
        </div>
      </form>

      <label className="file">
        Or upload PGN files
        <input
          type="file"
          accept=".pgn,application/x-chess-pgn,text/plain"
          multiple
          disabled={running}
          onChange={(event) => {
            void runPgn(event.target.files)
            event.target.value = ''
          }}
        />
      </label>

      <p className="hint">
        For PGN files, type your name above as it appears in the files, so the app knows which side you played. Your
        games are stored in this browser only.
      </p>

      <div role="status" aria-live="polite">
        {status.kind === 'running' && (
          <p>{status.summary ? describeProgress(status.summary) : 'Importing…'}</p>
        )}
        {status.kind === 'done' && (
          <p>
            {status.cancelled && 'Import cancelled. '}
            {describe(status.summary, status.cancelled ? undefined : status.mode)}
          </p>
        )}
        {status.kind === 'done' && status.uploadedAs !== undefined && Boolean(status.summary.sideUnknown) && (
          <p className="warning">{sideWarning(status.summary.sideUnknown ?? 0, status.uploadedAs)}</p>
        )}
      </div>
      {status.kind === 'error' && (
        <p role="alert" className="error">
          {status.message}
          {status.summary && status.summary.added > 0 && ` ${plural(status.summary.added, 'game')} were saved before the error.`}
        </p>
      )}
    </section>
  )
}
