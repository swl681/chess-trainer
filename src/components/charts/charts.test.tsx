import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BarList, SegmentBar, StatTiles, TrendChart } from './index'

/** Every attribute of every SVG element and every inline style, to look for values that are not numbers. */
function drawnValues(container: HTMLElement): string {
  const values: string[] = []
  for (const element of container.querySelectorAll('svg, svg *, [style]')) {
    for (const attribute of element.attributes) values.push(`${attribute.name}=${attribute.value}`)
  }
  return values.join('\n')
}

function expectNoBadNumbers(container: HTMLElement) {
  expect(drawnValues(container)).not.toMatch(/NaN|Infinity|undefined/)
}

const MISTAKES = [
  { key: 'missed-mate', label: 'Missed mate', value: 18, secondary: 9 },
  { key: 'missed-capture', label: 'Missed capture', value: 12, secondary: 5 },
  { key: 'hung-piece', label: 'Hung piece', value: 6, secondary: 6 },
  { key: 'other', label: 'Other', value: 24, secondary: 0, note: 'No rule could name these' },
]

describe('BarList', () => {
  it('has an accessible name and gives every value as text in a list', () => {
    render(<BarList title="What goes wrong most" items={MISTAKES} />)
    const chart = screen.getByRole('region', { name: 'What goes wrong most' })
    const rows = within(chart).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Missed mate18',
      'Missed capture12',
      'Hung piece6',
      'Other24No rule could name these',
    ])
  })

  it('shows shares of a total', () => {
    render(<BarList title="Types" items={MISTAKES} total={60} />)
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByText('30%')).toBeInTheDocument()
    expect(within(rows[3]).getByText('40%')).toBeInTheDocument()
  })

  it('formats values with the formatter', () => {
    render(<BarList title="Types" items={MISTAKES} valueLabel={(value) => `${value} mistakes`} />)
    expect(screen.getByText('18 mistakes')).toBeInTheDocument()
  })

  it('names the secondary value in words and draws it as a part of the bar', () => {
    const { container } = render(
      <BarList title="Types" items={MISTAKES} showSecondary secondaryLabel={(value) => `${value} blunders`} />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByText('9 blunders')).toBeInTheDocument()
    // None of "Other" is a blunder, so that row says nothing about blunders.
    expect(rows[3]).not.toHaveTextContent('blunders')
    expect(rows[3].querySelector('.chart-key')).toBeNull()
    expect(rows[1]).toHaveTextContent('Missed capture125 blunders')
    // All of "Hung piece" is blunders and none of "Other" is.
    expect(rows[0].querySelectorAll('.chart-bar-part')).toHaveLength(2)
    expect(rows[2].querySelectorAll('.chart-bar-part.strong')).toHaveLength(1)
    expect(rows[2].querySelectorAll('.chart-bar-part')).toHaveLength(1)
    expect(rows[3].querySelectorAll('.chart-bar-part.strong')).toHaveLength(0)
    expectNoBadNumbers(container)
  })

  it('draws the bars against `max` when given, and against the largest row when that is larger', () => {
    const widths = (view: HTMLElement) =>
      Array.from(view.querySelectorAll<HTMLElement>('.chart-bar-fill'), (fill) => fill.style.width)
    const items = [
      { key: 'a', label: 'A', value: 80 },
      { key: 'b', label: 'B', value: 40 },
    ]
    const without = render(<BarList title="Rates" items={items} />)
    expect(widths(without.container)).toEqual(['100%', '50%'])
    without.unmount()

    const against = render(<BarList title="Rates" items={items} max={100} />)
    expect(widths(against.container)).toEqual(['80%', '40%'])
    against.unmount()

    // A row above `max` still fits, and a `max` that is no amount is ignored.
    const over = render(<BarList title="Rates" items={items} max={60} />)
    expect(widths(over.container)).toEqual(['100%', '50%'])
    over.unmount()
    const bad = render(<BarList title="Rates" items={items} max={NaN} />)
    expect(widths(bad.container)).toEqual(['100%', '50%'])
  })

  it('joins a secondary caption and a note', () => {
    render(
      <BarList
        title="Types"
        showSecondary
        secondaryLabel={(value) => `${value} blunders`}
        items={[{ key: 'a', label: 'A', value: 3, secondary: 2, note: 'A note' }]}
      />,
    )
    expect(screen.getByRole('listitem')).toHaveTextContent('2 blunders · A note')
  })

  it('does not call a part everything, and takes a value above the total as all of it', () => {
    render(
      <BarList
        title="Types"
        total={200}
        items={[
          { key: 'a', label: 'Nearly all', value: 199 },
          { key: 'b', label: 'All', value: 200 },
          { key: 'c', label: 'More', value: 250 },
        ]}
      />,
    )
    const shares = [...document.querySelectorAll('.chart-bar-share')].map((share) => share.textContent)
    expect(shares).toEqual(['>99%', '100%', '100%'])
  })

  it('keeps room for both parts of a bar, however small one of them is', () => {
    render(
      <BarList
        title="Types"
        showSecondary
        items={[
          { key: 'a', label: 'One of many', value: 1000, secondary: 1 },
          { key: 'b', label: 'All but one', value: 199, secondary: 198 },
          { key: 'c', label: 'Small', value: 1, secondary: 1 },
        ]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0].querySelectorAll('.chart-bar-part')).toHaveLength(2)
    expect(rows[1].querySelectorAll('.chart-bar-part')).toHaveLength(2)
    const fills = [...document.querySelectorAll<HTMLElement>('.chart-bar-fill')].map((fill) => fill.style.minWidth)
    expect(fills).toEqual(['6px', '6px', '2px'])
  })

  it('scales the bars to the largest value', () => {
    render(<BarList title="Types" items={MISTAKES} />)
    const widths = [...document.querySelectorAll<HTMLElement>('.chart-bar-fill')].map((bar) => bar.style.width)
    expect(widths).toEqual(['75%', '50%', '25%', '100%'])
  })

  it('says so when there is nothing to show', () => {
    render(<BarList title="Types" items={[]} />)
    expect(screen.getByRole('region', { name: 'Types' })).toHaveTextContent('Nothing to show yet')
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('treats all zeros as nothing to show', () => {
    const { container } = render(<BarList title="Types" items={[{ key: 'a', label: 'A', value: 0 }]} total={0} />)
    expect(screen.getByText('Nothing to show yet')).toBeInTheDocument()
    expectNoBadNumbers(container)
  })

  it('renders a single row', () => {
    render(<BarList title="Types" items={[MISTAKES[0]]} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(document.querySelector<HTMLElement>('.chart-bar-fill')?.style.width).toBe('100%')
  })

  it('clamps negative and non-finite values to zero and a secondary value to its row', () => {
    const { container } = render(
      <BarList
        title="Types"
        total={NaN}
        showSecondary
        items={[
          { key: 'a', label: 'Negative', value: -4, secondary: 2 },
          { key: 'b', label: 'Not a number', value: NaN, secondary: NaN },
          { key: 'c', label: 'Endless', value: Infinity },
          { key: 'd', label: 'Huge', value: 1e300, secondary: Infinity },
          { key: 'e', label: 'Small', value: 1, secondary: 7 },
        ]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((row) => row.querySelector('strong')?.textContent)).toEqual([
      '0',
      '0',
      '0',
      (1e300).toLocaleString(undefined, { maximumFractionDigits: 2 }),
      '1',
    ])
    expect(rows[4]).toHaveTextContent('of which 1')
    expect(rows[0].querySelector('.chart-bar-fill')).toBeNull()
    expectNoBadNumbers(container)
  })

  it('renders very long labels', () => {
    const label = 'Missedaveryveryverylongdiscoveredattackwithnospaces '.repeat(6)
    render(<BarList title="Types" items={[{ key: 'long', label, value: 3, note: label }]} />)
    expect(screen.getByRole('listitem')).toHaveTextContent(label.trim())
  })

  it('can keep the title for screen readers only', () => {
    render(<BarList title="Types" items={MISTAKES} hideTitle />)
    expect(screen.getByRole('heading', { name: 'Types' })).toHaveClass('chart-sr-only')
    expect(screen.getByRole('region', { name: 'Types' })).toBeInTheDocument()
  })
})

const GROUPS = [
  { key: 'g1', label: 'Games 1 to 10', value: 2.9 },
  { key: 'g2', label: 'Games 11 to 20', value: 2.4 },
  { key: 'g3', label: 'Games 21 to 30', value: 2.1 },
  { key: 'g4', label: 'Games 31 to 36', value: 1.5, partial: true },
]

describe('TrendChart', () => {
  it('has an accessible name and gives every value in a table', () => {
    const { container } = render(
      <TrendChart title="Blunders per game" points={GROUPS} yLabel="Blunders per game" xLabel="Games" />,
    )
    const chart = screen.getByRole('region', { name: 'Blunders per game' })
    const table = within(chart).getByRole('table', { name: 'Blunders per game' })
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Games',
      'Blunders per game',
    ])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual([
      'Games 1 to 102.9',
      'Games 11 to 202.4',
      'Games 21 to 302.1',
      'Games 31 to 361.5 (incomplete)',
    ])
    // The drawing is for the eye only. The table carries the data.
    expect(container.querySelector('.chart-trend-plot')).toHaveAttribute('aria-hidden', 'true')
    expectNoBadNumbers(container)
  })

  it('explains the incomplete group in text and draws it as a ring', () => {
    const { container } = render(<TrendChart title="Trend" points={GROUPS} yLabel="Blunders per game" />)
    expect(screen.getByText('The ring (Games 31 to 36) is a group that is not complete yet.')).toBeInTheDocument()
    expect(container.querySelectorAll('circle.chart-dot.partial')).toHaveLength(1)
    expect(container.querySelectorAll('path.chart-line.partial')).toHaveLength(1)
  })

  it('has no such explanation when every group is complete', () => {
    render(<TrendChart title="Trend" points={GROUPS.slice(0, 3)} yLabel="Blunders per game" />)
    expect(screen.queryByText(/not complete yet/)).not.toBeInTheDocument()
  })

  it('takes another explanation', () => {
    render(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" partialNote="The last 6 games only." />)
    expect(screen.getByText('The last 6 games only.')).toBeInTheDocument()
  })

  it('starts the y axis at zero', () => {
    const { container } = render(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" />)
    const ticks = [...container.querySelectorAll('g > text')].map((text) => text.textContent)
    expect(ticks).toEqual(['0', '1', '2', '3'])
  })

  it('formats values with the formatter', () => {
    render(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" valueLabel={(value) => value.toFixed(2)} />)
    expect(screen.getByRole('cell', { name: '2.90' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: '1.50 (incomplete)' })).toBeInTheDocument()
  })

  it('shows the table on the screen on request', () => {
    render(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" />)
    expect(screen.getByRole('table').parentElement).toHaveClass('chart-sr-only')
    fireEvent.click(screen.getByRole('button', { name: 'Show the numbers' }))
    expect(screen.getByRole('table').parentElement).not.toHaveClass('chart-sr-only')
    fireEvent.click(screen.getByRole('button', { name: 'Hide the numbers' }))
    expect(screen.getByRole('table').parentElement).toHaveClass('chart-sr-only')
  })

  it('writes small values so that no two ticks read the same', () => {
    const points = [0.02, 0.015, 0.012, 0.008].map((value, i) => ({ key: `g${i}`, label: `G${i}`, value }))
    const { container } = render(<TrendChart title="Trend" points={points} yLabel="Rate" />)
    const ticks = [...container.querySelectorAll('g > text')].map((text) => text.textContent)
    expect(ticks).toEqual(['0', '0.005', '0.01', '0.015', '0.02'])
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual(['G00.02', 'G10.015', 'G20.012', 'G30.008'])
  })

  it('does not let a comparison point without a group stretch the scale', () => {
    const { container } = render(
      <TrendChart
        title="Trend"
        yLabel="Rate"
        points={[
          { key: 'a', label: 'A', value: 2.9 },
          { key: 'b', label: 'B', value: 1.2 },
        ]}
        comparison={{ label: 'Other', points: [{ key: 'unknown', value: 99 }] }}
      />,
    )
    const ticks = [...container.querySelectorAll('g > text')].map((text) => text.textContent)
    expect(ticks).toEqual(['0', '1', '2', '3'])
    // With no point that matches, there is no second series at all.
    expect(container.querySelector('.chart-legend')).toBeNull()
    expect(screen.getAllByRole('columnheader')).toHaveLength(2)
  })

  describe('with text that can be measured', () => {
    const prototype = SVGElement.prototype as unknown as { getComputedTextLength?: () => number }

    afterEach(() => {
      delete prototype.getComputedTextLength
    })

    /** Every character as wide as the given number of pixels. */
    function measureAs(pixels: number) {
      prototype.getComputedTextLength = function (this: SVGElement) {
        return (this.textContent ?? '').length * pixels
      }
    }

    it('uses the measured width: wide text leaves only the last x label, cut short', () => {
      measureAs(30)
      const { container } = render(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" />)
      const labels = [...container.querySelectorAll('text.chart-x-label')]
      expect(labels).toHaveLength(1)
      expect(labels[0].textContent).toMatch(/^Games 31.*\u2026$|^Ga.*\u2026$/)
      expect(labels[0].textContent?.endsWith('\u2026')).toBe(true)
      expect(labels[0]).toHaveAttribute('text-anchor', 'end')
      expect(Number(labels[0].getAttribute('x'))).toBeLessThanOrEqual(320)
      // The table still has every label in full.
      expect(screen.getByRole('rowheader', { name: 'Games 31 to 36' })).toBeInTheDocument()
      // The probe that measures is taken out again.
      expect(container.querySelector('text[visibility="hidden"]')).toBeNull()
      expectNoBadNumbers(container)
    })

    it('uses the measured width: narrow text shows every x label', () => {
      measureAs(3)
      const { container } = render(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" />)
      const labels = [...container.querySelectorAll('text.chart-x-label')]
      expect(labels.map((label) => label.textContent)).toEqual(GROUPS.map((group) => group.label))
      expect(labels.map((label) => label.getAttribute('text-anchor'))).toEqual(['start', 'middle', 'middle', 'end'])
    })
  })

  it('says so instead of drawing a chart with no points', () => {
    const { container } = render(<TrendChart title="Trend" points={[]} yLabel="Rate" />)
    expect(screen.getByRole('region', { name: 'Trend' })).toHaveTextContent('Not enough data yet')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('gives the value of a single point in words instead of a chart', () => {
    const { container } = render(<TrendChart title="Trend" points={[GROUPS[3]]} yLabel="Rate" />)
    expect(screen.getByText('Not enough data yet')).toBeInTheDocument()
    expect(screen.getByText('One point so far. Games 31 to 36: 1.5 (incomplete)')).toBeInTheDocument()
    expect(container.querySelector('svg')).toBeNull()
  })

  it('starts measuring when points arrive after an empty start', () => {
    const { rerender, container } = render(<TrendChart title="Trend" points={[]} yLabel="Rate" />)
    rerender(<TrendChart title="Trend" points={GROUPS} yLabel="Rate" />)
    expect(container.querySelectorAll('circle.chart-dot')).toHaveLength(4)
  })

  it('draws a second series with its own shape and names both', () => {
    const { container } = render(
      <TrendChart
        title="Trend"
        points={GROUPS}
        yLabel="Per game"
        seriesLabel="Blunders"
        comparison={{
          label: 'Mistakes',
          points: [
            { key: 'g1', value: 4 },
            { key: 'g2', value: 3.5 },
            { key: 'g4', value: 3 },
            { key: 'unknown', value: 99 },
          ],
        }}
      />,
    )
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Group', 'Blunders', 'Mistakes'])
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual([
      'Games 1 to 102.94',
      'Games 11 to 202.43.5',
      'Games 21 to 302.1',
      'Games 31 to 361.5 (incomplete)3',
    ])
    expect(container.querySelectorAll('.chart-trend-plot rect.chart-dot.compare')).toHaveLength(3)
    expect(container.querySelector('.chart-legend')).toHaveTextContent('BlundersMistakes')
    // A point of the comparison that matches no group does not stretch the scale.
    const ticks = [...container.querySelectorAll('g > text')].map((text) => text.textContent)
    expect(ticks).toEqual(['0', '1', '2', '3', '4'])
    expectNoBadNumbers(container)
  })

  it('leaves out points that are not finite numbers and clamps negative ones to zero', () => {
    const { container } = render(
      <TrendChart
        title="Trend"
        yLabel="Rate"
        points={[
          { key: 'a', label: 'A', value: NaN },
          { key: 'b', label: 'B', value: -2 },
          { key: 'c', label: 'C', value: Infinity },
          { key: 'd', label: 'D', value: 3 },
        ]}
        comparison={{ label: 'Other', points: [{ key: 'b', value: NaN }, { key: 'd', value: -1 }] }}
      />,
    )
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual(['B0', 'D30'])
    expectNoBadNumbers(container)
  })

  it('draws all zeros and one huge value without bad numbers', () => {
    const zeros = render(
      <TrendChart title="Zeros" yLabel="Rate" points={GROUPS.map((point) => ({ ...point, value: 0 }))} />,
    )
    expectNoBadNumbers(zeros.container)
    const huge = render(
      <TrendChart
        title="Huge"
        yLabel="Rate"
        points={[
          { key: 'a', label: 'A', value: 1 },
          { key: 'b', label: 'B', value: Number.MAX_VALUE },
        ]}
      />,
    )
    expectNoBadNumbers(huge.container)
  })

  it('shows only labels that do not collide when there are many points', () => {
    const points = Array.from({ length: 30 }, (_, i) => ({
      key: `g${i}`,
      label: `Games ${i * 10 + 1} to ${i * 10 + 10}`,
      value: (i * 7) % 5,
    }))
    const { container } = render(<TrendChart title="Trend" points={points} yLabel="Rate" />)
    const labels = [...container.querySelectorAll('text.chart-x-label')].map((text) => text.textContent)
    expect(labels).toEqual(['Games 1 to 10', 'Games 291 to 300'])
    expect(container.querySelectorAll('circle.chart-dot')).toHaveLength(30)
    // Not a number on every point: the highest and the last only.
    expect(container.querySelectorAll('text.chart-point-value').length).toBeLessThanOrEqual(2)
    expect(screen.getAllByRole('row')).toHaveLength(31)
    expectNoBadNumbers(container)
  })

  it('renders very long labels', () => {
    const label = 'A very long name for a group of games that goes on and on '.repeat(4).trim()
    const { container } = render(
      <TrendChart
        title="Trend"
        yLabel="Rate"
        points={[
          { key: 'a', label, value: 1 },
          { key: 'b', label: `${label} again`, value: 2 },
        ]}
      />,
    )
    expect(screen.getByRole('rowheader', { name: label })).toBeInTheDocument()
    // Two labels this long can not both be shown: only the last one, cut short.
    const labels = [...container.querySelectorAll('text.chart-x-label')]
    expect(labels).toHaveLength(1)
    expect(labels[0].textContent).toMatch(/^A very long.*\u2026$/)
    expectNoBadNumbers(container)
  })
})

describe('StatTiles', () => {
  const TILES = [
    { key: 'games', label: 'Games analysed', value: 18 },
    {
      key: 'rate',
      label: 'Blunders per game',
      value: 2.1,
      caption: 'Last 10 games',
      direction: { trend: 'down' as const, tone: 'better' as const, text: 'down 0.4 from the 10 before' },
    },
    { key: 'with', label: 'Games with a blunder', value: '12 of 18', direction: { trend: 'flat' as const, text: 'no change' } },
    { key: 'time', label: 'Blunders under 30 seconds', value: 1234.5, direction: { trend: 'up' as const, tone: 'worse' as const, text: 'up 2' } },
  ]

  it('has an accessible name and gives every label and value as text', () => {
    render(<StatTiles title="Summary" tiles={TILES} />)
    const group = screen.getByRole('region', { name: 'Summary' })
    expect([...group.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
      'Games analysed',
      'Blunders per game',
      'Games with a blunder',
      'Blunders under 30 seconds',
    ])
    expect([...group.querySelectorAll('.chart-tile-value')].map((value) => value.textContent)).toEqual([
      '18',
      '2.1',
      '12 of 18',
      (1234.5).toLocaleString(),
    ])
    expect(within(group).getByText('Last 10 games')).toBeInTheDocument()
  })

  it('gives a direction in words and as an icon, not by colour alone', () => {
    render(<StatTiles title="Summary" tiles={TILES} />)
    const better = screen.getByText('Better: down 0.4 from the 10 before')
    expect(better.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText('Worse: up 2')).toBeInTheDocument()
    expect(screen.getByText('no change')).toBeInTheDocument()
    const shapes = [...document.querySelectorAll('.chart-tile-direction path')].map((path) => path.getAttribute('d'))
    expect(new Set(shapes).size).toBe(3)
  })

  it('shows its title on request', () => {
    render(<StatTiles title="Summary" tiles={TILES} showTitle />)
    expect(screen.getByRole('heading', { name: 'Summary' })).not.toHaveClass('chart-sr-only')
  })

  it('renders one tile and no tiles', () => {
    const { rerender } = render(<StatTiles title="Summary" tiles={[TILES[0]]} />)
    expect(document.querySelectorAll('.chart-tile')).toHaveLength(1)
    rerender(<StatTiles title="Summary" tiles={[]} />)
    expect(screen.getByRole('region', { name: 'Summary' })).toHaveTextContent('Nothing to show yet')
  })

  it('shows a negative number as it is and n/a for a number that is not finite', () => {
    render(
      <StatTiles
        title="Summary"
        tiles={[
          { key: 'down', label: 'Rating change', value: -12.5 },
          { key: 'nan', label: 'Not known', value: NaN },
          { key: 'inf', label: 'Endless', value: Infinity },
          { key: 'zero', label: 'Zero', value: 0 },
        ]}
      />,
    )
    const values = [...document.querySelectorAll('.chart-tile-value')].map((value) => value.textContent)
    expect(values).toEqual(['\u221212.5', 'n/a', 'n/a', '0'])
  })

  it('renders very long labels', () => {
    const label = 'Averyveryverylonglabelwithoutanyspacesinitatall'.repeat(5)
    render(<StatTiles title="Summary" tiles={[{ key: 'long', label, value: 1, caption: label }]} />)
    expect(screen.getAllByText(label)).toHaveLength(2)
  })
})

describe('SegmentBar', () => {
  const CLOCK = [
    { key: 'low', label: 'Under 30 seconds', value: 1 },
    { key: 'mid', label: '30 seconds to 2 minutes', value: 1 },
    { key: 'high', label: 'More than 2 minutes', value: 35 },
  ]

  it('has an accessible name and lists every part with its count and share', () => {
    const { container } = render(<SegmentBar title="Blunders by clock" segments={CLOCK} />)
    const chart = screen.getByRole('region', { name: 'Blunders by clock' })
    expect(within(chart).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Under 30 seconds13%',
      '30 seconds to 2 minutes13%',
      'More than 2 minutes3594%',
    ])
    expect(container.querySelector('.chart-segments-bar')).toHaveAttribute('aria-hidden', 'true')
    expectNoBadNumbers(container)
  })

  it('gives each part its own fill, shown again beside its name', () => {
    const { container } = render(<SegmentBar title="Clock" segments={CLOCK} />)
    const fill = (element: Element) => [...element.classList].find((name) => name.startsWith('chart-fill-'))
    const drawn = [...container.querySelectorAll('.chart-segment')].map(fill)
    expect(drawn).toEqual(['chart-fill-0', 'chart-fill-1', 'chart-fill-2'])
    expect([...container.querySelectorAll('.chart-swatch')].map(fill)).toEqual(drawn)
  })

  it('formats values with the formatter', () => {
    render(<SegmentBar title="Clock" segments={CLOCK} valueLabel={(value) => `${value} blunders`} />)
    expect(screen.getByText('35 blunders')).toBeInTheDocument()
  })

  it('draws nothing for a part at zero but still lists it', () => {
    const { container } = render(<SegmentBar title="Clock" segments={[CLOCK[0], { key: 'none', label: 'None', value: 0 }]} />)
    expect(container.querySelectorAll('.chart-segment')).toHaveLength(1)
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Under 30 seconds1100%', 'None00%'])
  })

  it('does not round a small part down to nothing', () => {
    render(
      <SegmentBar
        title="Clock"
        segments={[
          { key: 'a', label: 'A', value: 1 },
          { key: 'b', label: 'B', value: 999 },
        ]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('A11%')
    // And the other part is not called everything.
    expect(rows[1]).toHaveTextContent('B99999%')
  })

  it('fills its width whatever the size of the values', () => {
    const grow = () => [...document.querySelectorAll<HTMLElement>('.chart-segment')].map((part) => Number(part.style.flexGrow))
    const { rerender } = render(
      <SegmentBar
        title="Small"
        segments={[
          { key: 'a', label: 'A', value: 0.1 },
          { key: 'b', label: 'B', value: 0.2 },
        ]}
      />,
    )
    expect(grow()[0]).toBeCloseTo(1 / 3, 5)
    expect(grow()[1]).toBeCloseTo(2 / 3, 5)
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['A0.133%', 'B0.267%'])
    rerender(<SegmentBar title="Small" segments={[{ key: 'a', label: 'A', value: 0.5 }]} />)
    expect(grow()).toEqual([1])
    rerender(<SegmentBar title="Small" segments={CLOCK} />)
    expect(grow().reduce((a, b) => a + b, 0)).toBeCloseTo(1, 4)
  })

  it('keeps the folded part apart from a part of the caller with any key', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const keys = ['other', 'chart-other', 'part:other', 'a', 'b', 'c', 'd']
    render(<SegmentBar title="Keys" segments={keys.map((key) => ({ key, label: `Part ${key}`, value: 1 }))} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getAllByRole('listitem')[4]).toHaveTextContent('Other3')
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('says so when there is nothing to show', () => {
    const { rerender, container } = render(<SegmentBar title="Clock" segments={[]} />)
    expect(screen.getByRole('region', { name: 'Clock' })).toHaveTextContent('Nothing to show yet')
    rerender(<SegmentBar title="Clock" segments={CLOCK.map((segment) => ({ ...segment, value: 0 }))} />)
    expect(screen.getByText('Nothing to show yet')).toBeInTheDocument()
    expect(container.querySelector('.chart-segments-bar')).toBeNull()
  })

  it('folds the parts after the fourth into one', () => {
    const segments = [5, 4, 3, 2, 1, 1, 4].map((value, i) => ({ key: `s${i}`, label: `Part ${i + 1}`, value }))
    render(<SegmentBar title="Many" segments={segments} otherLabel="The rest" />)
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(5)
    expect(rows[4]).toHaveTextContent('The rest630%')
  })

  it('clamps negative and non-finite values to zero and survives a huge one', () => {
    const { container } = render(
      <SegmentBar
        title="Odd"
        segments={[
          { key: 'a', label: 'Negative', value: -3 },
          { key: 'b', label: 'Not a number', value: NaN },
          { key: 'c', label: 'Huge', value: Number.MAX_VALUE },
          { key: 'd', label: 'Also huge', value: Number.MAX_VALUE },
          { key: 'e', label: 'Endless', value: Infinity },
        ]}
      />,
    )
    const shares = [...container.querySelectorAll('.chart-segment-share')].map((share) => share.textContent)
    expect(shares).toEqual(['0%', '0%', '50%', '50%', '0%'])
    const grown = [...container.querySelectorAll<HTMLElement>('.chart-segment')].map((part) => part.style.flexGrow)
    expect(grown).toEqual(['0.5', '0.5'])
    expect(container.querySelectorAll('.chart-segment')).toHaveLength(2)
    expectNoBadNumbers(container)
  })

  it('renders very long labels', () => {
    const label = 'Withaverylongnameandnospacesatallanywhere'.repeat(6)
    render(<SegmentBar title="Long" segments={[{ key: 'a', label, value: 2 }]} />)
    expect(screen.getByText(label)).toBeInTheDocument()
  })
})

describe('every chart', () => {
  const charts = (props: { headingLevel?: 2 | 3 | 4; surface?: 'panel' | 'page' }) => (
    <>
      <BarList title="Bars" items={MISTAKES} {...props} />
      <TrendChart title="Trend" points={GROUPS} yLabel="Rate" {...props} />
      <TrendChart title="Trend without points" points={[]} yLabel="Rate" {...props} />
      <StatTiles title="Tiles" tiles={[{ key: 'a', label: 'A', value: 1 }]} {...props} />
      <SegmentBar title="Parts" segments={[{ key: 'a', label: 'A', value: 1 }]} {...props} />
    </>
  )
  const names = ['Bars', 'Trend', 'Trend without points', 'Tiles', 'Parts']

  it('has a heading of level 3 unless told otherwise', () => {
    const { rerender } = render(charts({}))
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(names)
    for (const headingLevel of [2, 4] as const) {
      rerender(charts({ headingLevel }))
      expect(screen.getAllByRole('heading', { level: headingLevel }).map((heading) => heading.textContent)).toEqual(names)
      expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0)
      for (const name of names) expect(screen.getByRole('region', { name })).toBeInTheDocument()
    }
  })

  it('is drawn for a panel unless it is told that it sits on the page', () => {
    const { rerender } = render(charts({}))
    expect(document.querySelectorAll('.chart')).toHaveLength(5)
    expect(document.querySelectorAll('.chart.chart-on-page')).toHaveLength(0)
    rerender(charts({ surface: 'page' }))
    expect(document.querySelectorAll('.chart.chart-on-page')).toHaveLength(5)
  })

  it('keeps its content in a body that the layouts follow', () => {
    render(charts({}))
    for (const chart of document.querySelectorAll('.chart')) {
      expect(chart.children).toHaveLength(2)
      expect(chart.children[1]).toHaveClass('chart-body')
    }
  })
})
