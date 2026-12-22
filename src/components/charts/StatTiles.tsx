import { useId } from 'react'
import './charts.css'
import { formatNumber } from './scale'

/** Which way a number moved, and whether that is good. */
export interface StatDirection {
  /** The shape of the icon: an arrow up, an arrow down or a level line. */
  trend: 'up' | 'down' | 'flat'
  /** Whether the change is good news. Shown as a word, with colour only as support. */
  tone?: 'better' | 'worse' | 'neutral'
  /** The change in words, for example "down 0.4 from the 10 games before". */
  text: string
}

/** One headline number. */
export interface StatTile {
  /** Tells the tiles apart. Unique in the row. */
  key: string
  /** What the number counts, in sentence case. */
  label: string
  /** The number. A number is formatted with at most two decimal places; a text is shown as it is. */
  value: number | string
  /** A small line of context below the number. */
  caption?: string
  /** How the number changed. */
  direction?: StatDirection
}

/** The props of `StatTiles`. */
export interface StatTilesProps {
  /** The accessible name of the group, and its heading when `showTitle` is set. */
  title: string
  /** The tiles, in order. */
  tiles: readonly StatTile[]
  /** Shows the title as a visible heading. Without it the heading is for screen readers only. */
  showTitle?: boolean
  /** Shown when there are no tiles. */
  emptyText?: string
}

const TONE_WORD = { better: 'Better', worse: 'Worse', neutral: '' } as const

const TREND_PATH = {
  up: 'M5 1 9.5 9h-9z',
  down: 'M5 9 .5 1h9z',
  flat: 'M1 4h8v2H1z',
} as const

/**
 * A group of headline numbers, two to a row on a phone and more where there is
 * room. A change is given as an icon shape and as words, never by colour alone.
 */
export function StatTiles({ title, tiles, showTitle = false, emptyText = 'Nothing to show yet' }: StatTilesProps) {
  const headingId = useId()
  return (
    <section className="chart" aria-labelledby={headingId}>
      <h3 id={headingId} className={showTitle ? 'chart-title' : 'chart-title chart-sr-only'}>
        {title}
      </h3>
      {tiles.length === 0 ? (
        <p className="chart-empty">{emptyText}</p>
      ) : (
        <dl className="chart-tiles">
          {tiles.map((tile) => {
            const tone = tile.direction?.tone ?? 'neutral'
            return (
              <div key={tile.key} className="chart-tile">
                <dt>{tile.label}</dt>
                <dd className="chart-tile-value">
                  {typeof tile.value === 'number' ? formatNumber(tile.value) : tile.value}
                </dd>
                {tile.caption && <dd className="chart-tile-caption">{tile.caption}</dd>}
                {tile.direction && (
                  <dd className={`chart-tile-direction ${tone}`}>
                    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
                      <path d={TREND_PATH[tile.direction.trend]} fill="currentColor" />
                    </svg>
                    {TONE_WORD[tone] && `${TONE_WORD[tone]}: `}
                    {tile.direction.text}
                  </dd>
                )}
              </div>
            )
          })}
        </dl>
      )}
    </section>
  )
}
