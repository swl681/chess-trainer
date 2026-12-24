import { useEffect, useRef, useState } from 'react'
import { pageVersion, runAppWorker, type AppWorker } from '../lib/appWorker'

interface Props {
  /** The notice waits while a training session is open, also behind another screen: a reload would end it. */
  hidden: boolean
  /** Whether an import is under way, which a reload would interrupt. */
  importing: boolean
  /** Whether an analysis is running, which a reload would interrupt. */
  analysing: boolean
}

/**
 * Keeps the app ready for use without a connection, and offers a new version
 * once it is ready. The page is reloaded only when the user asks for it.
 */
export function UpdateNotice({ hidden, importing, analysing }: Props) {
  const [ready, setReady] = useState(false)
  const worker = useRef<AppWorker | null>(null)

  useEffect(() => {
    const version = pageVersion()
    if (!version || !('serviceWorker' in navigator)) return
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } }
    const running = runAppWorker({
      container: navigator.serviceWorker,
      version,
      onUpdate: setReady,
      reload: () => window.location.reload(),
      keepEngine: !connection?.saveData,
    })
    worker.current = running
    return () => {
      running.stop()
      worker.current = null
    }
  }, [])

  const stops = [importing && 'the import', analysing && 'the analysis'].filter(Boolean).join(' and ')
  return (
    <div role="status" className="notice-place">
      {ready && !hidden && (
        <div className="notice">
          <p>
            A new version is ready.
            {stops && ` Reloading stops ${stops}. What is done so far is saved, and you can start again after it.`}
          </p>
          <button type="button" className="secondary small" onClick={() => worker.current?.update()}>
            Reload
          </button>
        </div>
      )}
    </div>
  )
}
