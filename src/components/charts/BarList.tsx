import { useId } from 'react'
import './charts.css'
import { cleanValue, formatNumber, fraction, shareText } from './scale'

/** One row of a `BarList`. */
export interface BarListItem {
  /** Tells the rows apart. Unique in the list. */
  key: string
  /** The name of the category. */
  label: string
  /** The amount the bar shows. Not a finite number, or below zero, counts as zero. */
  value: number
  /** A part of `value`, for example how many of the mistakes are blunders. Kept between zero and `value`. */
  secondary?: number
  /** A short remark shown below the name. */
  note?: string
}

/** The props of `BarList`. */
export interface BarListProps {
  /** The heading of the chart, and its accessible name. */
  title: string
  /** The rows, in the order they are shown. The list does not sort them. */
  items: readonly BarListItem[]
  /** With a total above zero, each row also shows its share of it. */
  total?: number
  /** Turns a value into text. Whole and decimal numbers with at most two places by default. */
  valueLabel?: (value: number) => string
  /** Draws `secondary` as a stronger first part of the bar and names it below the row. */
  showSecondary?: boolean
  /** Turns a secondary value into text, for example "9 blunders". */
  secondaryLabel?: (value: number) => string
  /** Keeps the heading for screen readers only. */
  hideTitle?: boolean
  /** Shown when there are no rows or every value is zero. */
  emptyText?: string
}

/**
 * A list of horizontal bars, one per category, all from the same baseline and
 * to the same scale (the largest value fills the width). Each row gives its
 * name and its value as text, so the list reads the same without the bars.
 */
export function BarList({
  title,
  items,
  total,
  valueLabel = formatNumber,
  showSecondary = false,
  secondaryLabel = (value) => `of which ${formatNumber(value)}`,
  hideTitle = false,
  emptyText = 'Nothing to show yet',
}: BarListProps) {
  const headingId = useId()
  const rows = items.map((item) => {
    const value = cleanValue(item.value)
    return {
      ...item,
      value,
      secondary: Math.min(value, cleanValue(item.secondary ?? 0)),
      hasSecondary: item.secondary !== undefined,
    }
  })
  const max = Math.max(0, ...rows.map((row) => row.value))

  return (
    <section className="chart chart-bars" aria-labelledby={headingId}>
      <h3 id={headingId} className={hideTitle ? 'chart-title chart-sr-only' : 'chart-title'}>
        {title}
      </h3>
      {max === 0 ? (
        <p className="chart-empty">{emptyText}</p>
      ) : (
        <ol role="list" className="chart-bar-rows">
          {rows.map((row) => {
            const share = total === undefined ? '' : shareText(row.value, total)
            const marked = showSecondary && row.hasSecondary
            const strong = marked ? row.secondary : 0
            return (
              <li key={row.key} className="chart-bar-row">
                <span className="chart-bar-label">{row.label}</span>
                <span className="chart-bar-value">
                  <strong>{valueLabel(row.value)}</strong>
                  {share && <span className="chart-bar-share">{share}</span>}
                </span>
                <span className="chart-bar-track" aria-hidden="true">
                  {row.value > 0 && (
                    <span
                      className="chart-bar-fill"
                      style={{ width: `${fraction(row.value, max) * 100}%`, minWidth: '3px' }}
                    >
                      {strong > 0 && <span className="chart-bar-part strong" style={{ flexGrow: strong / row.value }} />}
                      {row.value - strong > 0 && (
                        <span className="chart-bar-part" style={{ flexGrow: 1 - strong / row.value }} />
                      )}
                    </span>
                  )}
                </span>
                {(marked || row.note) && (
                  <span className="chart-bar-note">
                    {marked && (
                      <>
                        <span className="chart-key" aria-hidden="true" />
                        {secondaryLabel(row.secondary)}
                      </>
                    )}
                    {marked && row.note && ' · '}
                    {row.note}
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
