import { ChartFrame } from './frame'
import type { ChartFrameProps } from './frame'
import { cleanValue, exactShares, formatNumber, wholeShares } from './scale'

/** The most parts a `SegmentBar` draws. More are folded into one last part. */
export const MAX_SEGMENTS = 5

/** One part of a `SegmentBar`. */
export interface Segment {
  /** Tells the parts apart. Unique in the bar. */
  key: string
  /** The name of the part. */
  label: string
  /** The amount. Not a finite number, or below zero, counts as zero. */
  value: number
}

/** The props of `SegmentBar`. */
export interface SegmentBarProps extends ChartFrameProps {
  /**
   * The parts, in the order they are drawn from left to right. With more than
   * `MAX_SEGMENTS` parts, the first four are kept and the rest are added up
   * into one part named `otherLabel`.
   */
  segments: readonly Segment[]
  /** Turns a value into text. */
  valueLabel?: (value: number) => string
  /** The name of the part that holds the folded rest. */
  otherLabel?: string
  /** Shown when there are no parts or every value is zero. */
  emptyText?: string
}

/**
 * One bar split into a few parts of a whole. The list below it names every
 * part in the same order, with its amount and its share. Each part has its
 * own fill (solid, striped one way, striped the other way, outlined), shown
 * again beside its name, so the parts can be told apart without colour.
 * The shares are whole percentages that add up to 100, and a part above zero
 * shows at least 1%.
 */
export function SegmentBar({
  title,
  segments,
  valueLabel = formatNumber,
  otherLabel = 'Other',
  emptyText = 'Nothing to show yet',
  ...frame
}: SegmentBarProps) {
  // The keys get a prefix, so the key of the folded part can not be one of the caller's.
  const clean = segments.map((segment) => ({
    key: `part:${segment.key}`,
    label: segment.label,
    value: cleanValue(segment.value),
  }))
  const parts =
    clean.length > MAX_SEGMENTS
      ? [
          ...clean.slice(0, MAX_SEGMENTS - 1),
          {
            key: 'other',
            label: otherLabel,
            value: clean.slice(MAX_SEGMENTS - 1).reduce((sum, segment) => sum + segment.value, 0),
          },
        ]
      : clean
  const shares = wholeShares(parts.map((part) => part.value))
  const empty = parts.every((part) => part.value === 0)
  // The widths follow the exact shares, which add up to 1 whatever the values are.
  const widths = exactShares(parts.map((part) => part.value))

  return (
    <ChartFrame title={title} {...frame}>
      {empty ? (
        <p className="chart-empty">{emptyText}</p>
      ) : (
        <>
          <div className="chart-segments-bar" aria-hidden="true">
            {parts.map(
              (part, index) =>
                part.value > 0 && (
                  <span
                    key={part.key}
                    className={`chart-segment chart-fill-${index}`}
                    style={{ flexGrow: widths[index], flexBasis: 0 }}
                  />
                ),
            )}
          </div>
          <ul role="list" className="chart-segment-list">
            {parts.map((part, index) => (
              <li key={part.key}>
                <span className={`chart-swatch chart-fill-${index}`} aria-hidden="true" />
                <span className="chart-segment-label">{part.label}</span>
                <span className="chart-segment-value">
                  <strong>{valueLabel(part.value)}</strong>
                  <span className="chart-segment-share">
                    {shares[index]}%
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </ChartFrame>
  )
}
