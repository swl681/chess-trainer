import { useEffect, useRef, useState } from 'react'
import { pageVersion, runAppWorker, type AppWorker } from '../lib/appWorker'

interface Props {
  /** While a drill is on the screen the notice waits. */
  hidden: boolean
  /** Whether an analysis is running, which a reload would interrupt. */
  analysing: boolean
}

/**
 * Keeps the app ready for use without a connection, and offers a new version
 * once it is ready. The page is reloaded only when the user asks for it.
 */
export function UpdateNotice({ hidden, analysing }: Props) {
  const [ready, setReady] = useState(false)
  const worker = useRef<AppWorker | null>(null)

  useEffect(() => {
    const version = pageVersion()
    if (!version || !('serviceWorker' in navigator)) return
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } }
    const running = runAppWorker({
      container: navigator.serviceWorker,
      version,
      onUpdate: () => setReady(true),
      reload: () => window.location.reload(),
      keepEngine: !connection?.saveData,
    })
    worker.current = running
    return () => {
      running.stop()
      worker.current = null
    }
  }, [])

  return (
    <div role="status" className="notice-place">
      {ready && !hidden && (
        <div className="notice">
          <p>
            A new version is ready.
            {analysing && ' Reloading stops the analysis. The games analysed so far are saved, and you can go on after it.'}
          </p>
          <button type="button" className="secondary small" onClick={() => worker.current?.update()}>
            Reload
          </button>
        </div>
      )}
    </div>
  )
}
