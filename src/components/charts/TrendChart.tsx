import { useId, useLayoutEffect, useState } from 'react'
import { ChartFrame } from './frame'
import type { ChartFrameProps } from './frame'
import {
  cleanValue,
  clampCentre,
  decimalsForStep,
  estimateTextWidth,
  formatDecimals,
  layoutXLabels,
  niceScale,
  pointXs,
  truncateText,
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
export interface TrendChartProps extends ChartFrameProps {
  /** The points in order, oldest first. Meant for 2 to about 30. */
  points: readonly TrendPoint[]
  /** What the y axis measures, for example "Blunders per game". */
  yLabel: string
  /** What the points are, as the heading of the first column of the table. */
  xLabel?: string
  /** The name of the main series, when there is a comparison. `yLabel` by default. */
  seriesLabel?: string
  /**
   * Turns a value into text. By default the ticks get as many decimal places
   * as their step needs, so no two ticks read the same, and the values of the
   * points get one place more than that, and two at least.
   */
  valueLabel?: (value: number) => string
  /** At most one more series, drawn dashed with square markers. */
  comparison?: TrendComparison
  /** Replaces the sentence that explains the ring of an incomplete group. */
  partialNote?: string
  /** Shown instead of a chart when there are fewer than two points. */
  emptyText?: string
}

const HEIGHT = 200
const TOP = 24
const BOTTOM = 26
const FALLBACK_WIDTH = 320
/** Up to this many points each get their value written above them. */
const LABEL_ALL = 6
const SVG = 'http://www.w3.org/2000/svg'

interface Series {
  key: string
  label: string
  value: number
  partial?: boolean
}

/**
 * A ref to put on the element around the svg, the width of that element in
 * pixels, and a function that gives the width of a text as the svg draws it.
 * Widths are measured in the browser after the first paint is laid out; until
 * then, and where measuring is not possible, they are estimated.
 *
 * @param plain the texts drawn in the normal weight
 * @param strong the texts drawn as values of points
 */
function usePlotMeasures(plain: readonly string[], strong: readonly string[]) {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(FALLBACK_WIDTH)
  const [measured, setMeasured] = useState<ReadonlyMap<string, number>>(new Map())

  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const now = element.getBoundingClientRect().width
      if (Number.isFinite(now) && now > 0) setWidth(Math.round(now))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])

  const wanted = JSON.stringify([plain, strong])
  useLayoutEffect(() => {
    const svg = element?.querySelector('svg')
    if (!svg) return
    const probe = document.createElementNS(SVG, 'text')
    if (typeof probe.getComputedTextLength !== 'function') return
    const [plainTexts, strongTexts] = JSON.parse(wanted) as [string[], string[]]
    probe.setAttribute('visibility', 'hidden')
    svg.appendChild(probe)
    const widths = new Map<string, number>()
    const read = (texts: string[], className: string, prefix: string) => {
      probe.setAttribute('class', className)
      for (const text of texts) {
        probe.textContent = text
        const length = probe.getComputedTextLength()
        if (Number.isFinite(length) && length > 0) widths.set(prefix + text, Math.ceil(length) + 1)
      }
    }
    read(plainTexts, '', 'plain:')
    read(strongTexts, 'chart-point-value', 'strong:')
    svg.removeChild(probe)
    // The widths exist only once the text is in the page, so they can not be worked out while rendering.
    // oxlint-disable-next-line react/set-state-in-effect
    setMeasured(widths)
  }, [element, wanted])

  const textWidth = (text: string, kind: 'plain' | 'strong' = 'plain') =>
    measured.get(`${kind}:${text}`) ?? estimateTextWidth(text)
  return { setElement, width, textWidth }
}

/**
 * A line with a dot per point, for a short ordered series. The y axis starts
 * at zero. The numbers are also in a table: always there for a screen reader,
 * and shown on the screen with the button below the chart.
 */
export function TrendChart({
  points,
  yLabel,
  xLabel = 'Group',
  seriesLabel,
  valueLabel,
  comparison,
  partialNote,
  emptyText = 'Not enough data yet',
  ...frame
}: TrendChartProps) {
  const series: Series[] = points
    .filter((point) => Number.isFinite(point.value))
    .map((point) => ({ ...point, value: cleanValue(point.value) }))
  // Only the points of the comparison that belong to a point of the main series count.
  const keys = new Set(series.map((point) => point.key))
  const compared = new Map<string, number>()
  for (const point of comparison?.points ?? []) {
    if (keys.has(point.key) && Number.isFinite(point.value)) compared.set(point.key, cleanValue(point.value))
  }

  if (series.length < 2) {
    const pointText = valueLabel ?? ((value: number) => formatDecimals(value, 2))
    return (
      <ChartFrame {...frame}>
        <p className="chart-empty">{emptyText}</p>
        {series.length === 1 && (
          <p className="chart-note">
            One point so far. {series[0].label}: {pointText(series[0].value)}
            {series[0].partial ? ' (incomplete)' : ''}
          </p>
        )}
      </ChartFrame>
    )
  }

  return (
    <ChartFrame {...frame}>
      <TrendPlot
        title={frame.title}
        series={series}
        compared={compared}
        comparisonLabel={compared.size > 0 ? comparison?.label : undefined}
        yLabel={yLabel}
        xLabel={xLabel}
        mainName={seriesLabel ?? yLabel}
        valueLabel={valueLabel}
        partialNote={partialNote}
      />
    </ChartFrame>
  )
}

interface TrendPlotProps {
  title: string
  series: Series[]
  compared: ReadonlyMap<string, number>
  /** Set when there is a comparison series to draw. */
  comparisonLabel?: string
  yLabel: string
  xLabel: string
  mainName: string
  valueLabel?: (value: number) => string
  partialNote?: string
}

/** The drawing, the note and the table of a `TrendChart` with two points or more. */
function TrendPlot({
  title,
  series,
  compared,
  comparisonLabel,
  yLabel,
  xLabel,
  mainName,
  valueLabel,
  partialNote,
}: TrendPlotProps) {
  const tableId = useId()
  const [tableShown, setTableShown] = useState(false)
  const hasComparison = comparisonLabel !== undefined

  const scale = niceScale(Math.max(...series.map((point) => point.value), ...compared.values()))
  const tickDecimals = decimalsForStep(scale.ticks[1] - scale.ticks[0])
  const tickText = valueLabel ?? ((value: number) => formatDecimals(value, tickDecimals))
  const pointText = valueLabel ?? ((value: number) => formatDecimals(value, Math.max(2, tickDecimals + 1)))
  const tickTexts = scale.ticks.map(tickText)
  const texts = series.map((point) => pointText(point.value))

  const { setElement, width: measuredWidth, textWidth } = usePlotMeasures(
    [...tickTexts, ...series.map((point) => point.label)],
    texts,
  )
  const width = Math.max(200, measuredWidth)
  const left = Math.min(width / 2, Math.max(...tickTexts.map((text) => textWidth(text))) + 8)
  const xs = pointXs(series.length, left + 12, width - 14)
  const y = (value: number) => HEIGHT - BOTTOM - (cleanValue(value) / scale.max) * (HEIGHT - TOP - BOTTOM)
  const last = series.length - 1

  // The first label starts at its left edge and the last one ends at its right
  // edge, so a width that was measured a little short never pushes them out.
  const labelWidths = series.map((point) => textWidth(point.label))
  const xLabels = layoutXLabels(xs, labelWidths, 0, width).map(({ index, x }) => {
    const half = Math.min(labelWidths[index], width) / 2
    if (index === last) {
      // Alone and still too wide: cut short. The table has the whole label.
      return { index, x: x + half, anchor: 'end' as const, text: truncateText(series[index].label, labelWidths[index], width) }
    }
    if (index === 0) return { index, x: x - half, anchor: 'start' as const, text: series[index].label }
    return { index, x, anchor: 'middle' as const, text: series[index].label }
  })

  // Which points get their value written above them: all of a few, otherwise
  // the last and the highest, so the numbers never crowd the line.
  const widest = Math.max(...texts.map((text) => textWidth(text, 'strong')))
  let labelled: number[]
  if (!hasComparison && series.length <= LABEL_ALL && xs[1] - xs[0] >= widest + 6) {
    labelled = series.map((_, index) => index)
  } else {
    const top = series.reduce((best, point, index) => (point.value > series[best].value ? index : best), 0)
    const apart = xs[last] - xs[top] >= (textWidth(texts[last], 'strong') + textWidth(texts[top], 'strong')) / 2 + 6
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
    const textSize = textWidth(texts[index], 'strong')
    // Kept to the right of the tick labels and inside the drawing.
    const x = clampCentre(xs[index], textSize, left, width)
    const others = dots.filter((dot) => !(dot.main && dot.index === index))
    const baseline = valueLabelBaseline(x, y(series[index].value), textSize, others, 0, HEIGHT - BOTTOM)
    return baseline === null ? [] : [{ index, x, baseline }]
  })

  return (
    <>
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
            {comparisonLabel}
          </li>
        </ul>
      ) : (
        <p className="chart-y-label" aria-hidden="true">
          {yLabel}
        </p>
      )}
      <div className="chart-trend-plot" ref={setElement} aria-hidden="true">
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} focusable="false">
          {scale.ticks.map((tick, index) => (
            <g key={tick}>
              <line className="chart-grid-line" x1={left} x2={width} y1={y(tick)} y2={y(tick)} />
              <text x={left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
                {tickTexts[index]}
              </text>
            </g>
          ))}
          {xLabels.map(({ index, x, anchor, text }) => (
            <text key={series[index].key} className="chart-x-label" x={x} y={HEIGHT - 6} textAnchor={anchor}>
              {text}
            </text>
          ))}
          {hasComparison && (
            <>
              <path
                className="chart-line compare"
                d={path(comparedIndexes, (index) => compared.get(series[index].key) ?? 0)}
              />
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
      {/* The table is always there for a screen reader. The button shows it on the screen as well. */}
      <button
        type="button"
        className="secondary small chart-numbers-toggle"
        aria-expanded={tableShown}
        aria-controls={tableId}
        onClick={() => setTableShown(!tableShown)}
      >
        {tableShown ? 'Hide the numbers' : 'Show the numbers'}
      </button>
      {/* A table takes the room of its cells whatever its height is set to, so a wrapper hides it. */}
      <div id={tableId} className={tableShown ? 'chart-numbers' : 'chart-numbers chart-sr-only'}>
        <table>
          <caption className="chart-sr-only">{title}</caption>
          <thead>
            <tr>
              <th scope="col">{xLabel}</th>
              <th scope="col">{mainName}</th>
              {hasComparison && <th scope="col">{comparisonLabel}</th>}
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
                {hasComparison && <td>{compared.has(point.key) ? pointText(compared.get(point.key) ?? 0) : ''}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
