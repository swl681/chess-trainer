import { useEffect, useRef, useState } from 'react'
import { BackupError, backupFileName, buildBackup, parseBackup, type Backup } from '../lib/backup'
import { downloadFile, saveFile } from '../lib/saveFile'
import { BACKUP_SETTING, type GameOwner, type GameStore, type RemoveResult, type RestoreResult } from '../lib/store'

/** From this many practised drills on, the panel points out that there is no backup. */
const PROGRESS_WORTH_KEEPING = 5

function count(n: number, one: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`
}

function ownerName(owner: GameOwner): string {
  return owner.key === null ? 'Uploaded games, your side not known' : owner.name
}

function isStorageFull(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'QuotaExceededError'
}

function describeRestore(result: RestoreResult): string {
  const parts = [`Backup restored. ${count(result.added, 'game')} added.`]
  if (result.existing > 0) parts.push(`${count(result.existing, 'game')} already here and kept.`)
  if (result.progress > 0) parts.push(`Progress on ${count(result.progress, 'drill')} taken from the backup.`)
  if (result.different > 0) parts.push(`${count(result.different, 'game')} left as here, because the backup differs.`)
  return parts.join(' ')
}

type Status =
  | { kind: 'idle' }
  | { kind: 'working'; message: string }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }
  /** The backup is ready but not handed over yet: the share sheet needs a tap, or was closed. */
  | { kind: 'ready'; file: File; leftOut: number; message: string }

interface Props {
  store: GameStore
  /** False while another screen is shown and this one is only kept in place. */
  active: boolean
  /** Changes when stored games or drills may have changed. */
  revision: number
  /** Whether an import is under way. */
  importing: boolean
  /** Whether a drill session is open. */
  inSession: boolean
  /** Whether stored mistakes are still waiting for their types. */
  typesPending: boolean
  /** Merges a checked backup into the stored data. */
  onRestore: (backup: Backup) => Promise<RestoreResult>
  /** Deletes the games of one player, see `GameStore.removeOwner`. */
  onRemove: (key: string | null) => Promise<RemoveResult>
}

/** What is stored in this browser: backup, restore, and removing the games of one player. */
export function DataPanel({ store, active, revision, importing, inSession, typesPending, onRestore, onRemove }: Props) {
  const [owners, setOwners] = useState<GameOwner[]>([])
  const [lastBackup, setLastBackup] = useState<number | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [confirming, setConfirming] = useState<GameOwner | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const question = useRef<HTMLParagraphElement>(null)
  /** What gets the focus when the question closes: the button that opened it. */
  const asked = useRef<HTMLElement | null>(null)
  const working = status.kind === 'working'

  useEffect(() => {
    if (!active) return
    let cancelled = false
    Promise.all([store.listOwners(), store.getSetting(BACKUP_SETTING)])
      .then(([found, saved]) => {
        if (cancelled) return
        const time = Number(saved ?? Number.NaN)
        setOwners(found)
        setLastBackup(Number.isFinite(time) ? time : null)
        setLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setStatus({ kind: 'error', message: "Your data could not be read from this browser's storage." })
      })
    return () => {
      cancelled = true
    }
  }, [store, active, revision])

  useEffect(() => {
    if (confirming) question.current?.focus()
    else asked.current?.focus()
    if (!confirming) asked.current = null
  }, [confirming])

  /** Gives the file to the user and, once that worked, records that there is a backup. */
  async function handOver(file: File, leftOut: number, how: (file: File) => ReturnType<typeof saveFile>) {
    try {
      const outcome = await how(file)
      if (outcome !== 'saved') {
        const message = outcome === 'tap-again' ? 'Your backup is ready.' : 'The backup was not saved.'
        setStatus({ kind: 'ready', file, leftOut, message })
        return
      }
      const now = Date.now()
      await store.setSetting(BACKUP_SETTING, String(now))
      setLastBackup(now)
      const without = leftOut > 0 ? ` ${count(leftOut, 'damaged record')} could not be included.` : ''
      setStatus({ kind: 'done', message: `Backup made: ${file.name}.${without} Keep the file somewhere safe.` })
    } catch {
      setStatus({ kind: 'error', message: 'The backup could not be made. Try again.' })
    }
  }

  async function backUp() {
    setStatus({ kind: 'working', message: 'Making the backup…' })
    try {
      const now = Date.now()
      const built = buildBackup(await store.readBackupRecords(), now)
      const file = new File([built.text], backupFileName(now), { type: 'application/json' })
      await handOver(file, built.leftOut, saveFile)
    } catch {
      setStatus({ kind: 'error', message: 'The backup could not be made. Try again.' })
    }
  }

  async function restore(file: File | undefined) {
    if (!file) return
    setStatus({ kind: 'working', message: 'Restoring the backup…' })
    try {
      const result = await onRestore(parseBackup(await file.text()))
      setStatus({ kind: 'done', message: describeRestore(result) })
    } catch (error) {
      const message =
        error instanceof BackupError
          ? error.message
          : isStorageFull(error)
            ? "This browser's storage is full, so the backup could not be restored. Nothing was changed."
            : 'The backup could not be restored. Nothing was changed. Try again.'
      setStatus({ kind: 'error', message })
    }
  }

  async function remove(owner: GameOwner) {
    // The button that asked goes away with the games, so the focus goes to the heading.
    asked.current = heading.current
    setConfirming(null)
    setStatus({ kind: 'working', message: 'Removing the games…' })
    try {
      const { removed, handedOver } = await onRemove(owner.key)
      const moved = handedOver > 0 ? ` ${count(handedOver, 'game')} kept for the other player.` : ''
      setStatus({ kind: 'done', message: `${count(removed, 'game')} removed.${moved}` })
    } catch {
      setStatus({ kind: 'error', message: 'The games could not be removed. Nothing was changed. Try again.' })
    }
  }

  const practised = owners.reduce((sum, owner) => sum + owner.practised, 0)
  const restoreWaits = importing
    ? 'You can restore a backup when the import has ended.'
    : inSession
      ? 'You can restore a backup when your training session has ended.'
      : typesPending
        ? 'You can restore a backup when the mistake types are worked out.'
        : null
  const restoreDisabled = working || restoreWaits !== null

  return (
    <section className="panel data" aria-labelledby="data-heading">
      <h2 id="data-heading" tabIndex={-1} ref={heading}>
        Your data
      </h2>
      <p>
        Your games and your training progress are only in this browser. A backup keeps them safe and can move them to
        another device.
      </p>
      {loaded && owners.length > 0 && (
        <p>
          {lastBackup === null ? 'No backup made yet.' : `Last backup: ${new Date(lastBackup).toLocaleDateString()}.`}
          {lastBackup === null &&
            practised >= PROGRESS_WORTH_KEEPING &&
            ` You have practised ${count(practised, 'drill')}, so now is a good time for one.`}
        </p>
      )}

      <div className="actions">
        <button type="button" disabled={working || owners.length === 0} onClick={() => void backUp()}>
          Save a backup
        </button>
      </div>
      <label className="file">
        Restore a backup
        <input
          type="file"
          accept=".json,application/json"
          disabled={restoreDisabled}
          onChange={(event) => {
            void restore(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      </label>
      <p className="hint">
        {restoreWaits ?? 'Restoring adds to what is here. No game and no progress on this device is lost.'}
      </p>

      <div role="status" aria-live="polite">
        {(status.kind === 'working' || status.kind === 'done' || status.kind === 'ready') && <p>{status.message}</p>}
      </div>
      {status.kind === 'ready' && (
        <div className="actions">
          <button type="button" onClick={() => void handOver(status.file, status.leftOut, saveFile)}>
            Share the backup
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              void handOver(status.file, status.leftOut, async (file) => {
                downloadFile(file)
                return 'saved'
              })
            }
          >
            Download it
          </button>
        </div>
      )}
      {status.kind === 'error' && (
        <p role="alert" className="error">
          {status.message}
        </p>
      )}

      {owners.length > 0 && (
        <>
          <h3 id="owners-heading">Whose games are stored</h3>
          <ul className="owners" aria-labelledby="owners-heading">
            {owners.map((owner) => (
              <li key={owner.key ?? ''}>
                <span className="owner-name">
                  {ownerName(owner)}: {count(owner.games, 'game')}
                </span>
                <button
                  type="button"
                  className="secondary small"
                  aria-label={`Remove ${ownerName(owner)}`}
                  disabled={working || importing || confirming !== null}
                  onClick={(event) => {
                    asked.current = event.currentTarget
                    setConfirming(owner)
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {confirming && (
        <div
          role="group"
          aria-labelledby="remove-question"
          className="confirm"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setConfirming(null)
          }}
        >
          <p id="remove-question" tabIndex={-1} ref={question}>
            Remove {count(confirming.games, 'game')}
            {confirming.key === null ? ' without a known side' : ` of ${confirming.name}`}? The analysis of these games
            goes too
            {confirming.drills > 0 &&
              `, with ${count(confirming.drills, 'drill')} and your progress on ${confirming.practised.toLocaleString()} of them`}
            .
            {confirming.shared > 0 &&
              ` ${count(confirming.shared, 'game')} against another player stored here will stay as ${confirming.shared === 1 ? 'a game' : 'games'} of that player, to be analysed again.`}{' '}
            This cannot be undone. Save a backup first if you may want them back.
          </p>
          <div className="actions">
            <button type="button" disabled={working} onClick={() => void remove(confirming)}>
              Remove {count(confirming.games - confirming.shared, 'game')}
            </button>
            <button type="button" className="secondary" onClick={() => setConfirming(null)}>
              Keep them
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
