import { useId } from 'react'
import type { ReactNode } from 'react'
import './charts.css'

/** The props every chart takes for its heading and its surface. */
export interface ChartFrameProps {
  /** The heading of the chart, and its accessible name. */
  title: string
  /** Keeps the heading for screen readers only. */
  hideTitle?: boolean
  /** The level of the heading: h2, h3 or h4. 3 by default. */
  headingLevel?: 2 | 3 | 4
  /**
   * What the chart sits on. The gaps between marks, the rings around dots and
   * the halo of the numbers are painted in the colour of that surface: a
   * panel (the default) or the bare page. For any other background, set the
   * CSS variable `--chart-surface` on the chart or a parent of it.
   */
  surface?: 'panel' | 'page'
}

/**
 * The outside of every chart: a section named by its heading, as wide as the
 * room it is given. The body is the container that the layouts inside follow.
 */
export function ChartFrame({
  title,
  hideTitle = false,
  headingLevel = 3,
  surface = 'panel',
  children,
}: ChartFrameProps & { children: ReactNode }) {
  const headingId = useId()
  const Heading = `h${headingLevel}` as const
  return (
    <section className={surface === 'page' ? 'chart chart-on-page' : 'chart'} aria-labelledby={headingId}>
      <Heading id={headingId} className={hideTitle ? 'chart-title chart-sr-only' : 'chart-title'}>
        {title}
      </Heading>
      <div className="chart-body">{children}</div>
    </section>
  )
}
