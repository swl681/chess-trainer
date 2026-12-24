import type { GameStore } from '../store'
import { analyseGame, DEFAULT_DEPTH, UnreadableGameError, type AnalysedGame } from './analyseGame'
import { createYielder } from '../yieldToPage'
import { mistakeDetailsForMoves, type Classifier } from './mistakeDetails'
import { EngineDownloadError } from '../engine/download'
import type { Engine, EngineFactory } from './types'

/** How many waiting games are read from storage at a time. */
const BATCH_SIZE = 20

/** Standard starting position, used to check that a new engine works at all. */
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

/**
 * Thrown when the run cannot go on because the engine itself is broken:
 * it could not be started (`phase` is `start`), or a newly started engine
 * could not even search the starting position (`phase` is `search`).
 */
export class EngineFailedError extends Error {
  readonly phase: 'start' | 'search'

  constructor(phase: 'start' | 'search', cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    const what = phase === 'start' ? 'The chess engine could not be started' : 'The chess engine is not working'
    super(`${what}: ${detail}`, { cause })
    this.name = 'EngineFailedError'
    this.phase = phase
  }
}

/** Marks a failure to start the engine, as opposed to a failed search. */
class StartFailure extends Error {
  constructor(cause: unknown) {
    super('Engine start failed', { cause })
  }
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface QueueProgress {
  /** Games dealt with in this run, including the skipped ones. */
  done: number
  /** Games this run has to deal with: `done` plus the games still waiting. */
  total: number
  /** Games of this run that could not be analysed. */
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
  createEngine: EngineFactory
  /**
   * Labels each flagged move. Mistakes are stored without labels when it is
   * absent, and a move it throws on is stored without labels too.
   */
  classify?: Classifier
  /** Engine search depth in plies. Default 10. */
  depth?: number
  /** Stops the run. The game in progress is dropped and analysed again next time. */
  signal?: AbortSignal
  onProgress?: (progress: QueueProgress) => void
}

export interface QueueResult {
  /** Games dealt with in this run, including the skipped ones. */
  done: number
  /** Games that could not be analysed. */
  skipped: number
  /** Whether the run ended because the signal aborted, with games still waiting. */
  stopped: boolean
}

/**
 * Analyses every stored game that has no analysis made with the current rules
 * (`ANALYSIS_RULES`), one at a time, and saves each game's analysis and
 * mistakes as soon as it is done. Games never analysed come first, then those
 * due to be checked again, each newest first. A game that failed under
 * earlier rules is among the latter, so it gets another try.
 * Each mistake is stored with its labels, game phase and clock (see
 * `mistakeDetails`).
 *
 * The run can be stopped with the signal or by closing the page at any time.
 * Only the game in progress is lost, and the next run carries on with the
 * games that are left. Games imported while a run is going are picked up by
 * the same run.
 *
 * One engine is used for all games. It is started when the first game needs
 * it (games with a complete Lichess analysis do not) and disposed when the
 * run ends.
 *
 * When a search fails, a new engine is started and the game is tried once
 * more. After a second failure the new engine is checked on the starting
 * position. If that works, the game is the problem: it is stored as analysed
 * with an `error` (see `StoredAnalysis`) and skipped, so it cannot block the
 * games after it, now or on later runs. A game that already had a good analysis
 * made with earlier rules keeps that one instead. If the check fails too, or the engine
 * cannot be started twice in a row, the engine is the problem: the run
 * rejects with an `EngineFailedError` and no game is marked. A failed download
 * of the engine is not tried a second time: the user is told at once.
 *
 * A game whose moves cannot be replayed is stored with an `error` and skipped
 * in the same way.
 *
 * A game that is removed or replaced while it is analysed is not saved and
 * not counted. A new copy is analysed in its turn.
 *
 * Resolves when no games are left or the signal aborts. Rejects on an engine
 * failure as described, or with the storage error when saving fails.
 */
export async function runAnalysisQueue(options: QueueOptions): Promise<QueueResult> {
  const { store, createEngine, classify, depth = DEFAULT_DEPTH, signal, onProgress } = options
  let engine: Engine | undefined
  const getEngine = async () => {
    try {
      return (engine ??= await createEngine({ signal }))
    } catch (error) {
      throw new StartFailure(error)
    }
  }
  const dropEngine = () => {
    engine?.dispose()
    engine = undefined
  }

  const pause = createYielder()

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
      const [games, stored, analysed, outdated] = await Promise.all([
        store.listUnanalysedGames(BATCH_SIZE),
        store.countGames(),
        store.countAnalysedGames(),
        store.countOutdatedAnalyses(),
      ])
      total = done + Math.max(games.length, stored - analysed + outdated)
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
        let failure = ''
        try {
          try {
            result = await analyse()
          } catch (error) {
            if (signal?.aborted || error instanceof UnreadableGameError) throw error
            // Without a connection a second try only makes the user wait longer.
            if (error instanceof StartFailure && error.cause instanceof EngineDownloadError) throw error
            // Anything else is the engine: a failed engine cannot recover, so
            // start a new one and give this game one more try.
            dropEngine()
            result = await analyse()
          }
        } catch (error) {
          if (signal?.aborted) break
          if (error instanceof UnreadableGameError) {
            failure = error.message
          } else {
            dropEngine()
            if (error instanceof StartFailure) throw new EngineFailedError('start', error.cause)
            // Two failed searches. Is it this game or the engine? A new engine
            // that can search the starting position puts the blame on the game.
            try {
              await (await getEngine()).evaluate(START_FEN, { depth: 1, signal })
            } catch (broken) {
              if (signal?.aborted) break
              dropEngine()
              if (broken instanceof StartFailure) throw new EngineFailedError('start', broken.cause)
              throw new EngineFailedError('search', broken)
            }
            failure = `The engine failed twice on this game: ${detailOf(error)}`
          }
        }

        let saved: boolean
        if (result) {
          // Classifying is slow work on the main thread, so the page gets a
          // turn in between. A game is saved whole or, when stopped here, not at all.
          const mistakes = await mistakeDetailsForMoves(game, result.mistakes, { classify, pause, signal })
          if (mistakes === null) break
          saved = await store.saveAnalysis(result.analysis, game.playedAt, mistakes, game)
        } else {
          // A game that was only due to be checked again keeps what is known
          // about it, and its review cards. Saving that again marks it as done.
          const earlier = await store.getAnalysis(game.id)
          if (earlier && earlier.error === undefined) {
            // The side can have become known after that analysis, which then
            // flagged the moves of both players.
            const mistakes = (await store.listGameMistakes(game.id)).filter(
              (mistake) => game.userColor === undefined || (mistake.color === 'w') === (game.userColor === 'white'),
            )
            saved = await store.saveAnalysis(earlier, game.playedAt, mistakes, game)
          } else {
            saved = await store.saveAnalysis(
              { gameId: game.id, source: 'engine', evals: [], analysedAt: Date.now(), error: failure },
              game.playedAt,
              [],
              game,
            )
          }
          if (saved) skipped++
        }
        // The game was removed or replaced meanwhile. The list is read again,
        // because the same can be true of the games after it.
        if (!saved) break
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
