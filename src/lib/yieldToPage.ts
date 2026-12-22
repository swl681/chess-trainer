/** How long a stretch of work may run before the page gets a turn, in milliseconds. */
export const WORK_BUDGET_MS = 40

/**
 * Makes a function to call between the steps of long work on the main
 * thread. It resolves at once while the work has run for less than the
 * budget, and otherwise first lets the page handle input, painting and
 * timers.
 *
 * Pausing by elapsed time, not after every step, keeps the number of pauses
 * low. That matters in a hidden tab, where browsers delay each timer by a
 * second or more.
 *
 * @param budgetMs Milliseconds of work between pauses. Default 40.
 * @param now The clock, for tests.
 */
export function createYielder(
  budgetMs: number = WORK_BUDGET_MS,
  now: () => number = () => performance.now(),
): () => Promise<void> {
  let started = now()
  return async () => {
    if (now() - started < budgetMs) return
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    started = now()
  }
}
