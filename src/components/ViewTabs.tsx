import type { MouseEvent, ReactNode } from 'react'
import type { View } from '../lib/view'

const VIEWS: readonly { view: View; label: string }[] = [
  { view: 'games', label: 'Games' },
  { view: 'train', label: 'Train' },
  { view: 'progress', label: 'Progress' },
]

/** Shows a view for a plain click on a link to it. */
function follow(event: MouseEvent, view: View, onChange: (view: View) => void) {
  // A click that asks for a new tab or window is left to the browser.
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  onChange(view)
}

interface Props {
  view: View
  onChange: (view: View) => void
}

/**
 * The bar that switches between the screens. Each entry is a link to the
 * hash of its view, so it can be opened, bookmarked and reloaded.
 */
export function ViewTabs({ view, onChange }: Props) {
  return (
    <nav className="views" aria-label="Views">
      {VIEWS.map((entry) => (
        <a
          key={entry.view}
          href={`#${entry.view}`}
          aria-current={entry.view === view ? 'page' : undefined}
          onClick={(event) => follow(event, entry.view, onChange)}
        >
          {entry.label}
        </a>
      ))}
    </nav>
  )
}

/** A link in the text of one screen that opens another one. */
export function ViewLink({ view, onChange, children }: { view: View; onChange: (view: View) => void; children: ReactNode }) {
  return (
    <a href={`#${view}`} onClick={(event) => follow(event, view, onChange)}>
      {children}
    </a>
  )
}
