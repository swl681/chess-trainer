import type { View } from '../lib/view'

const VIEWS: readonly { view: View; label: string }[] = [
  { view: 'games', label: 'Games' },
  { view: 'train', label: 'Train' },
]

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
          onClick={(event) => {
            // A click that asks for a new tab or window is left to the browser.
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            onChange(entry.view)
          }}
        >
          {entry.label}
        </a>
      ))}
    </nav>
  )
}
