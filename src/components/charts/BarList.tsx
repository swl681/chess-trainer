import { ChartFrame } from './frame'
import type { ChartFrameProps } from './frame'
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
export interface BarListProps extends ChartFrameProps {
  /** The rows, in the order they are shown. The list does not sort them. */
  items: readonly BarListItem[]
  /**
   * With a total above zero, each row also shows its share of it. A value
   * below the total reads ">99%" at most, and a value above it reads "100%".
   */
  total?: number
  /**
   * The value that fills the width, for example 100 for percentages. Without
   * it, and when a row is larger than it, the largest row fills the width.
   */
  max?: number
  /** Turns a value into text. Whole and decimal numbers with at most two places by default. */
  valueLabel?: (value: number) => string
  /**
   * Draws `secondary` as a stronger first part of the bar and names it below
   * the row. A row whose secondary value is zero gets neither.
   */
  showSecondary?: boolean
  /** Turns a secondary value into text, for example "9 blunders". */
  secondaryLabel?: (value: number) => string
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
  max: full,
  valueLabel = formatNumber,
  showSecondary = false,
  secondaryLabel = (value) => `of which ${formatNumber(value)}`,
  emptyText = 'Nothing to show yet',
  ...frame
}: BarListProps) {
  const rows = items.map((item) => {
    const value = cleanValue(item.value)
    return {
      ...item,
      value,
      secondary: Math.min(value, cleanValue(item.secondary ?? 0)),
    }
  })
  const max = Math.max(0, ...rows.map((row) => row.value))
  const scale = Math.max(max, cleanValue(full ?? 0))

  return (
    <ChartFrame title={title} {...frame}>
      {max === 0 ? (
        <p className="chart-empty">{emptyText}</p>
      ) : (
        <ol role="list" className="chart-bar-rows">
          {rows.map((row) => {
            const share = total === undefined ? '' : shareText(row.value, total)
            const strong = showSecondary ? row.secondary : 0
            const marked = strong > 0
            const parts = (strong > 0 ? 1 : 0) + (row.value - strong > 0 ? 1 : 0)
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
                      style={{ width: `${fraction(row.value, scale) * 100}%`, minWidth: `${parts * 4 - 2}px` }}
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
    </ChartFrame>
  )
}
