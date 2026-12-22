import type { GameStore } from '../store'
import { analyseGame, DEFAULT_DEPTH, UnreadableGameError, type AnalysedGame } from './analyseGame'
import type { Engine, FlaggedMove, MistakeLabel } from './types'

/** How many un-analysed games are read from storage at a time. */
const BATCH_SIZE = 20

/** Thrown when the engine failed twice in a row on the same game. */
export class EngineFailedError extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`The chess engine failed twice in a row: ${detail}`, { cause })
    this.name = 'EngineFailedError'
  }
}

export interface QueueProgress {
  /** Games dealt with in this run, including the skipped ones. */
  done: number
  /** Games this run has to deal with: `done` plus the games still waiting. */
  total: number
  /** Games of this run that were skipped because their moves could not be replayed. */
  skipped: number
  /** The game being analysed. Absent between games and at the end. */
  current?: {
    gameId: string
    /** Positions evaluated so far. */
    position: number
    /** Positions in the game: the move count plus 1. */
    positions: number
  }
}

export interface QueueOptions {
  store: GameStore
  /**
   * Starts an engine. Called only when a game needs one, and a second time
   * when the first engine fails.
   */
  createEngine: () => Promise<Engine>
  /**
   * Labels each flagged move. Mistakes are stored without labels when it is
   * absent, and a move it throws on is stored without labels too.
   */
  classify?: (flagged: FlaggedMove) => MistakeLabel[]
  /** Engine search depth in plies. Default 10. */
  depth?: number
  /** Stops the run. The game in progress is dropped and analysed again next time. */
  signal?: AbortSignal
  onProgress?: (progress: QueueProgress) => void
}

export interface QueueResult {
  /** Games dealt with in this run, including the skipped ones. */
  done: number
  /** Games skipped because their moves could not be replayed. */
  skipped: number
  /** Whether the run ended because the signal aborted, with games still waiting. */
  stopped: boolean
}

/**
 * Analyses every stored game that has no analysis yet, newest first, one at a
 * time, and saves each game's analysis and mistakes as soon as it is done.
 *
 * The run can be stopped with the signal or by closing the page at any time.
 * Only the game in progress is lost, and the next run carries on with the
 * games that are left. Games imported while a run is going are picked up by
 * the same run.
 *
 * One engine is used for all games. It is started when the first game needs
 * it (games with a complete Lichess analysis do not) and disposed when the
 * run ends. When the engine fails, a new one is started and the game is tried
 * once more. A second failure on the same game rejects with an
 * `EngineFailedError`.
 *
 * A game whose moves cannot be replayed is stored as analysed with an `error`
 * (see `StoredAnalysis`) and skipped, so it is not tried again on later runs.
 *
 * Resolves when no games are left or the signal aborts. Rejects on an engine
 * failure as described, or with the storage error when saving fails.
 */
export async function runAnalysisQueue(options: QueueOptions): Promise<QueueResult> {
  const { store, createEngine, classify, depth = DEFAULT_DEPTH, signal, onProgress } = options
  let engine: Engine | undefined
  const getEngine = async () => (engine ??= await createEngine())
  const dropEngine = () => {
    engine?.dispose()
    engine = undefined
  }

  const labelsFor = (flagged: FlaggedMove): MistakeLabel[] => {
    try {
      return classify?.(flagged) ?? []
    } catch {
      return []
    }
  }

  let done = 0
  let skipped = 0
  let total = 0
  const report = (current?: QueueProgress['current']) => {
    const progress: QueueProgress = { done, total, skipped }
    if (current) progress.current = current
    onProgress?.(progress)
  }

  try {
    while (!signal?.aborted) {
      const [games, stored, analysed] = await Promise.all([
        store.listUnanalysedGames(BATCH_SIZE),
        store.countGames(),
        store.countAnalysedGames(),
      ])
      total = done + Math.max(games.length, stored - analysed)
      if (games.length === 0) break

      for (const game of games) {
        if (signal?.aborted) break
        report({ gameId: game.id, position: 0, positions: 0 })
        const analyse = () =>
          analyseGame(game, {
            getEngine,
            depth,
            signal,
            onProgress: (position, positions) => report({ gameId: game.id, position, positions }),
          })

        let result: AnalysedGame | undefined
        let unreadable = ''
        try {
          try {
            result = await analyse()
          } catch (error) {
            if (signal?.aborted || error instanceof UnreadableGameError) throw error
            // Anything else is the engine: a failed engine cannot recover, so
            // start a new one and give this game one more try.
            dropEngine()
            try {
              result = await analyse()
            } catch (again) {
              if (signal?.aborted || again instanceof UnreadableGameError) throw again
              throw new EngineFailedError(again)
            }
          }
        } catch (error) {
          if (signal?.aborted) break
          if (!(error instanceof UnreadableGameError)) throw error
          unreadable = error.message
        }

        if (result) {
          const mistakes = result.mistakes.map((flagged) => ({ ...flagged, labels: labelsFor(flagged) }))
          await store.saveAnalysis(result.analysis, game.playedAt, mistakes)
        } else {
          await store.saveAnalysis(
            { gameId: game.id, source: 'engine', evals: [], analysedAt: Date.now(), error: unreadable },
            game.playedAt,
            [],
          )
          skipped++
        }
        done++
        report()
      }
    }
  } finally {
    dropEngine()
  }

  const stopped = signal?.aborted === true && done < total
  report()
  return { done, skipped, stopped }
}
