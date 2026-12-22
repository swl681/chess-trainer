import { useId, useLayoutEffect, useState } from 'react'
import './charts.css'
import {
  cleanValue,
  clampCentre,
  estimateTextWidth,
  formatNumber,
  layoutXLabels,
  niceScale,
  pointXs,
  valueLabelBaseline,
} from './scale'

/** One point of a `TrendChart`. */
export interface TrendPoint {
  /** Tells the points apart, and matches a point of the comparison series. Unique in a series. */
  key: string
  /** The name of the point on the x axis, for example "Games 1 to 10". */
  label: string
  /**
   * The value. Below zero counts as zero. A point whose value is not a finite
   * number (NaN, Infinity) is left out, because there is nothing true to draw.
   */
  value: number
  /** The point covers an incomplete group. It is drawn as a ring and explained below the chart. */
  partial?: boolean
}

/** A second series, drawn for comparison only. */
export interface TrendComparison {
  /** The name of the series, shown in the legend and in the table. */
  label: string
  /** Its points. Each is matched to a point of the main series by `key`; others are left out. */
  points: readonly Pick<TrendPoint, 'key' | 'value'>[]
}

/** The props of `TrendChart`. */
export interface TrendChartProps {
  /** The heading of the chart, and its accessible name. */
  title: string
  /** The points in order, oldest first. Meant for 2 to about 30. */
  points: readonly TrendPoint[]
  /** What the y axis measures, for example "Blunders per game". */
  yLabel: string
  /** What the points are, as the heading of the first column of the table. */
  xLabel?: string
  /** The name of the main series, when there is a comparison. `yLabel` by default. */
  seriesLabel?: string
  /** Turns a value into text. */
  valueLabel?: (value: number) => string
  /** At most one more series, drawn dashed with square markers. */
  comparison?: TrendComparison
  /** Replaces the sentence that explains the ring of an incomplete group. */
  partialNote?: string
  /** Keeps the heading for screen readers only. */
  hideTitle?: boolean
  /** Shown instead of a chart when there are fewer than two points. */
  emptyText?: string
}

const HEIGHT = 200
const TOP = 24
const BOTTOM = 26
const FALLBACK_WIDTH = 320
/** Up to this many points each get their value written above them. */
const LABEL_ALL = 6

/** A ref to put on an element, and its width in pixels, kept up to date. A fallback where it cannot be measured. */
function useWidth(): [(element: HTMLDivElement | null) => void, number] {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(FALLBACK_WIDTH)
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const measured = element.getBoundingClientRect().width
      if (Number.isFinite(measured) && measured > 0) setWidth(Math.round(measured))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width]
}

/**
 * A line with a dot per point, for a short ordered series. The y axis starts
 * at zero. The numbers are also in a table: always there for a screen reader,
 * and shown on the screen with the button below the chart.
 */
export function TrendChart({
  title,
  points,
  yLabel,
  xLabel = 'Group',
  seriesLabel,
  valueLabel = formatNumber,
  comparison,
  partialNote,
  hideTitle = false,
  emptyText = 'Not enough data yet',
}: TrendChartProps) {
  const headingId = useId()
  const [plotRef, measured] = useWidth()
  const [tableShown, setTableShown] = useState(false)

  const series = points
    .filter((point) => Number.isFinite(point.value))
    .map((point) => ({ ...point, value: cleanValue(point.value) }))
  const compared = new Map<string, number>()
  for (const point of comparison?.points ?? []) {
    if (Number.isFinite(point.value)) compared.set(point.key, cleanValue(point.value))
  }
  const hasComparison = comparison !== undefined && series.some((point) => compared.has(point.key))
  const mainName = seriesLabel ?? yLabel
  const heading = (
    <h3 id={headingId} className={hideTitle ? 'chart-title chart-sr-only' : 'chart-title'}>
      {title}
    </h3>
  )

  if (series.length < 2) {
    return (
      <section className="chart" aria-labelledby={headingId}>
        {heading}
        <p className="chart-empty">{emptyText}</p>
        {series.length === 1 && (
          <p className="chart-note">
            One point so far. {series[0].label}: {valueLabel(series[0].value)}
            {series[0].partial ? ' (incomplete)' : ''}
          </p>
        )}
      </section>
    )
  }

  const width = Math.max(200, measured)
  const scale = niceScale(Math.max(...series.map((point) => point.value), ...compared.values()))
  const tickTexts = scale.ticks.map(valueLabel)
  const left = Math.min(width / 3, Math.max(...tickTexts.map((text) => estimateTextWidth(text))) + 8)
  const plotLeft = left + 12
  const plotRight = width - 14
  const xs = pointXs(series.length, plotLeft, plotRight)
  const y = (value: number) => HEIGHT - BOTTOM - (cleanValue(value) / scale.max) * (HEIGHT - TOP - BOTTOM)
  const last = series.length - 1

  const xLabels = layoutXLabels(
    xs,
    series.map((point) => estimateTextWidth(point.label)),
    0,
    width,
  )

  // Which points get their value written above them: all of a few, otherwise
  // the last and the highest, so the numbers never crowd the line.
  const texts = series.map((point) => valueLabel(point.value))
  const widest = Math.max(...texts.map((text) => estimateTextWidth(text)))
  const step = xs[1] - xs[0]
  let labelled: number[]
  if (!hasComparison && series.length <= LABEL_ALL && step >= widest + 6) {
    labelled = series.map((_, index) => index)
  } else {
    const top = series.reduce((best, point, index) => (point.value > series[best].value ? index : best), 0)
    const apart = xs[last] - xs[top] >= (estimateTextWidth(texts[last]) + estimateTextWidth(texts[top])) / 2 + 6
    labelled = top !== last && apart ? [top, last] : [last]
  }

  const path = (indexes: number[], value: (index: number) => number) =>
    indexes.map((index, i) => `${i === 0 ? 'M' : 'L'}${xs[index].toFixed(1)} ${y(value(index)).toFixed(1)}`).join(' ')
  const comparedIndexes = series.map((_, index) => index).filter((index) => compared.has(series[index].key))
  const partials = series.filter((point) => point.partial)

  // A value is written above its point, or below when another point is in the
  // way, or not at all when both spots are taken. The table still has it.
  const dots = [
    ...series.map((point, index) => ({ index, main: true, x: xs[index], y: y(point.value) })),
    ...comparedIndexes.map((index) => ({ index, main: false, x: xs[index], y: y(compared.get(series[index].key) ?? 0) })),
  ]
  const valueLabels = labelled.flatMap((index) => {
    const textWidth = estimateTextWidth(texts[index])
    const x = clampCentre(xs[index], textWidth, 0, width)
    const others = dots.filter((dot) => !(dot.main && dot.index === index))
    const baseline = valueLabelBaseline(x, y(series[index].value), textWidth, others, 0, HEIGHT - BOTTOM)
    return baseline === null ? [] : [{ index, x, baseline }]
  })

  return (
    <section className="chart" aria-labelledby={headingId}>
      {heading}
      {hasComparison ? (
        <ul role="list" className="chart-legend" aria-hidden="true">
          <li>
            <svg width="28" height="10" viewBox="0 0 28 10" focusable="false">
              <path className="chart-line" d="M1 5H27" />
              <circle className="chart-dot" cx="14" cy="5" r="4" />
            </svg>
            {mainName}
          </li>
          <li>
            <svg width="28" height="10" viewBox="0 0 28 10" focusable="false">
              <path className="chart-line compare" d="M0 5H28" />
              <rect className="chart-dot compare" x="10.5" y="1.5" width="7" height="7" />
            </svg>
            {comparison.label}
          </li>
        </ul>
      ) : (
        <p className="chart-y-label" aria-hidden="true">
          {yLabel}
        </p>
      )}
      <div className="chart-trend-plot" ref={plotRef} aria-hidden="true">
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} focusable="false">
          {scale.ticks.map((tick, index) => (
            <g key={tick}>
              <line className="chart-grid-line" x1={left} x2={width} y1={y(tick)} y2={y(tick)} />
              <text x={left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
                {tickTexts[index]}
              </text>
            </g>
          ))}
          {xLabels.map(({ index, x }) => (
            <text key={series[index].key} className="chart-x-label" x={x} y={HEIGHT - 6} textAnchor="middle">
              {series[index].label}
            </text>
          ))}
          {hasComparison && (
            <>
              <path className="chart-line compare" d={path(comparedIndexes, (index) => compared.get(series[index].key) ?? 0)} />
              {comparedIndexes.map((index) => (
                <rect
                  key={series[index].key}
                  className="chart-dot compare"
                  x={xs[index] - 3.5}
                  y={y(compared.get(series[index].key) ?? 0) - 3.5}
                  width="7"
                  height="7"
                />
              ))}
            </>
          )}
          {/* One piece of line per step. A dotted piece leads to and from an incomplete group. */}
          {series.map(
            (point, index) =>
              index > 0 && (
                <path
                  key={point.key}
                  className={point.partial || series[index - 1].partial ? 'chart-line partial' : 'chart-line'}
                  d={path([index - 1, index], (i) => series[i].value)}
                />
              ),
          )}
          {series.map((point, index) => (
            <circle
              key={point.key}
              className={point.partial ? 'chart-dot partial' : 'chart-dot'}
              cx={xs[index]}
              cy={y(point.value)}
              r={point.partial ? 4.5 : 5}
            />
          ))}
          {valueLabels.map(({ index, x, baseline }) => (
            <text key={series[index].key} className="chart-point-value" x={x} y={baseline} textAnchor="middle">
              {texts[index]}
            </text>
          ))}
          {series.map((point, index) => (
            <circle key={point.key} cx={xs[index]} cy={y(point.value)} r="14" fill="transparent">
              <title>
                {point.label}: {texts[index]}
                {point.partial ? ' (incomplete)' : ''}
              </title>
            </circle>
          ))}
        </svg>
      </div>
      {partials.length > 0 && (
        <p className="chart-note">
          {partialNote ??
            `The ring (${partials.map((point) => point.label).join(', ')}) is a group that is not complete yet.`}
        </p>
      )}
      <button type="button" className="secondary small chart-numbers-toggle" onClick={() => setTableShown(!tableShown)}>
        {tableShown ? 'Hide the numbers' : 'Show the numbers'}
      </button>
      {/* A table takes the room of its cells whatever its height is set to, so a wrapper hides it. */}
      <div className={tableShown ? 'chart-numbers' : 'chart-numbers chart-sr-only'}>
        <table>
          <caption className="chart-sr-only">{title}</caption>
          <thead>
            <tr>
              <th scope="col">{xLabel}</th>
              <th scope="col">{mainName}</th>
              {hasComparison && <th scope="col">{comparison.label}</th>}
            </tr>
          </thead>
          <tbody>
            {series.map((point, index) => (
              <tr key={point.key}>
                <th scope="row">{point.label}</th>
                <td>
                  {texts[index]}
                  {point.partial ? ' (incomplete)' : ''}
                </td>
                {hasComparison && <td>{compared.has(point.key) ? valueLabel(compared.get(point.key) ?? 0) : ''}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
