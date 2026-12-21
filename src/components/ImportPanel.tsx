import { useRef, useState, type FormEvent } from 'react'
import type { ImportSummary } from '../lib/game'
import { importFromLichess, importFromPgn } from '../lib/importer'
import { isValidUsername, LichessError } from '../lib/lichess'
import type { GameStore, ImportedRange } from '../lib/store'

const LIMITS = [
  { value: '100', label: 'Latest 100 games' },
  { value: '500', label: 'Latest 500 games' },
  { value: '1000', label: 'Latest 1,000 games' },
  { value: 'all', label: 'All games' },
]

type Status =
  | { kind: 'idle' }
  | { kind: 'running'; summary: ImportSummary | null; cancellable: boolean }
  | { kind: 'done'; summary: ImportSummary; cancelled: boolean }
  | { kind: 'error'; message: string; summary: ImportSummary | null }

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}

function describe(summary: ImportSummary): string {
  const parts = [`Added ${plural(summary.added, 'game')}.`]
  if (summary.duplicates) parts.push(`${plural(summary.duplicates, 'game')} already imported.`)
  if (summary.skipped) parts.push(`${plural(summary.skipped, 'game')} skipped (variants or no moves).`)
  if (summary.failed) parts.push(`${plural(summary.failed, 'game')} could not be read.`)
  return parts.join(' ')
}

interface Props {
  store: GameStore
  username: string
  onUsernameChange: (username: string) => void
  /** Games already imported for the current username, if any. */
  range: ImportedRange | null
  /** Called whenever stored games may have changed. */
  onChange: () => void
}

export function ImportPanel({ store, username, onUsernameChange, range, onChange }: Props) {
  const [limit, setLimit] = useState('500')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const abort = useRef<AbortController | null>(null)
  const running = status.kind === 'running'
  const name = username.trim()

  async function runLichess(mode: 'latest' | 'older') {
    if (!isValidUsername(name)) {
      setStatus({ kind: 'error', message: 'Enter your Lichess username.', summary: null })
      return
    }
    const controller = new AbortController()
    abort.current = controller
    let latest: ImportSummary | null = null
    setStatus({ kind: 'running', summary: null, cancellable: true })
    try {
      await store.setSetting('username', name)
      const summary = await importFromLichess({
        store,
        username: name,
        mode,
        max: limit === 'all' ? undefined : Number(limit),
        signal: controller.signal,
        onProgress: (progress) => {
          latest = progress
          setStatus({ kind: 'running', summary: progress, cancellable: true })
          onChange()
        },
      })
      setStatus({ kind: 'done', summary, cancelled: false })
    } catch (error) {
      if (controller.signal.aborted) {
        setStatus({ kind: 'done', summary: latest ?? { added: 0, duplicates: 0, skipped: 0, failed: 0 }, cancelled: true })
      } else {
        const message = error instanceof LichessError ? error.message : 'The import failed. Try again.'
        setStatus({ kind: 'error', message, summary: latest })
      }
    } finally {
      abort.current = null
      onChange()
    }
  }

  async function runPgn(files: FileList | null) {
    if (!files || files.length === 0) return
    setStatus({ kind: 'running', summary: null, cancellable: false })
    const total: ImportSummary = { added: 0, duplicates: 0, skipped: 0, failed: 0 }
    try {
      for (const file of Array.from(files)) {
        const summary = await importFromPgn(store, await file.text(), name || undefined)
        total.added += summary.added
        total.duplicates += summary.duplicates
        total.skipped += summary.skipped
        total.failed += summary.failed
      }
      setStatus({ kind: 'done', summary: total, cancelled: false })
    } catch {
      setStatus({ kind: 'error', message: 'That file could not be read.', summary: total })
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
      <h2 id="import-heading">Import games</h2>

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

      <p className="hint">Your games are stored in this browser only.</p>

      <div role="status" aria-live="polite">
        {status.kind === 'running' && (
          <p>{status.summary ? `Importing… ${plural(status.summary.added, 'game')} so far.` : 'Importing…'}</p>
        )}
        {status.kind === 'done' && (
          <p>
            {status.cancelled && 'Import cancelled. '}
            {describe(status.summary)}
          </p>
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
