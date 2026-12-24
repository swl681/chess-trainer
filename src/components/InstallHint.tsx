import { useEffect, useState } from 'react'
import { canBeAdded, HINT_SETTING, type Device } from '../lib/homeScreen'
import type { GameStore } from '../lib/store'

/** One quiet line that tells iPhone users how to put the app on the home screen, until they close it. */
export function InstallHint({ store }: { store: GameStore }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!canBeAdded(navigator as Device)) return
    let cancelled = false
    store.getSetting(HINT_SETTING).then(
      (closed) => {
        if (!cancelled) setShown(closed === undefined)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [store])
  if (!shown) return null
  return (
    <div className="notice">
      <p className="hint">
        To use this like an app, tap Share, then Add to Home Screen. As far as we know the app there keeps its own data,
        separate from Safari, so save a backup first and restore it there.
      </p>
      <button
        type="button"
        className="secondary small"
        aria-label="Close this hint"
        onClick={() => {
          setShown(false)
          document.getElementById('import-heading')?.focus()
          store.setSetting(HINT_SETTING, '1').catch(() => {
            // It is shown again next time, which does no harm.
          })
        }}
      >
        Close
      </button>
    </div>
  )
}
