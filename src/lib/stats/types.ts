/**
 * The numbers the dashboard shows, as plain data that is easy to render.
 * Every list item carries a stable `key`, a `label` in sentence case and its
 * numbers. All label text comes from `labels.ts`.
 *
 * Unless a field says otherwise, the numbers count the user's own blunders
 * and mistakes in the analysed games (see `GameCounts.analysed`).
 * Inaccuracies are counted in `Overview.inaccuracies` and nowhere else.
 */
import type { StoredGame } from '../game'
import type { StoredAnalysis, StoredMistake } from '../store'
import type { CardSummary } from '../training/scheduler'
import type { DrillKind, ReviewCard } from '../training/types'

/** The stored records the game statistics are worked out from. */
export interface StatsSource {
  games: readonly StoredGame[]
  /** Only the game and the failure are read, so a caller need not load whole analyses. */
  analyses: readonly Pick<StoredAnalysis, 'gameId' | 'error'>[]
  mistakes: readonly StoredMistake[]
}

/** Everything `dashboardStats` needs. */
export interface DashboardInput extends StatsSource {
  cards: readonly ReviewCard[]
  /** The current time, in milliseconds since the epoch. */
  now: number
  /** Analysed games per trend group. Defaults to `DEFAULT_TREND_GROUP_SIZE`. */
  trendGroupSize?: number
}

/**
 * How many stored games fall in each state. Every stored game is in exactly
 * one of `analysed`, `sideUnknown`, `failed` and `notAnalysed`, so these four
 * add up to `stored`.
 */
export interface GameCounts {
  stored: number
  /**
   * Games with a good analysis in which the user's side is known. Every
   * per-game rate divides by this, and only these games contribute mistakes.
   */
  analysed: number
  /** Games with a good analysis in which the user's side is not known. Left out of the statistics. */
  sideUnknown: number
  /** Games that could not be analysed. Left out of the statistics. */
  failed: number
  /** Games without a stored analysis so far. */
  notAnalysed: number
}

/**
 * The user's results over all stored games, analysed or not. The four
 * numbers add up to the number of stored games.
 */
export interface ResultCounts {
  wins: number
  losses: number
  draws: number
  /** Games without a result, and games in which the user's side is not known. */
  other: number
}

/** The headline numbers. */
export interface Overview {
  games: GameCounts
  results: ResultCounts
  blunders: number
  mistakes: number
  inaccuracies: number
  /** `blunders` plus `mistakes`. The total of every breakdown. */
  mistakesOrWorse: number
  /** 0 when no game is analysed. */
  blundersPerGame: number
  /** 0 when no game is analysed. */
  mistakesOrWorsePerGame: number
  /** Analysed games with at least one blunder by the user. */
  gamesWithBlunder: number
  /** `gamesWithBlunder` over analysed games, from 0 to 1. 0 when no game is analysed. */
  shareOfGamesWithBlunder: number
}

/** One row of a breakdown. */
export interface BreakdownRow {
  key: string
  label: string
  /** Blunders plus mistakes. */
  count: number
  blunders: number
  mistakes: number
  /** `count` over the breakdown's `total`, from 0 to 1. 0 when the total is 0. */
  share: number
}

/**
 * Blunders and mistakes split one way. In every breakdown except the one by
 * label each move is in exactly one row, so the rows add up to the totals.
 * By label a move counts under each of its labels, so the rows can add up
 * to more than the totals.
 */
export interface Breakdown<Row extends BreakdownRow = BreakdownRow> {
  rows: Row[]
  /** The number of moves counted: blunders plus mistakes. */
  total: number
  blunders: number
  mistakes: number
}

/** One Lichess speed. */
export interface SpeedRow extends BreakdownRow {
  /** The speed as stored, for example "rapid". Absent on the "Unknown" row. */
  speed?: string
  /** Analysed games at this speed. */
  games: number
  blundersPerGame: number
  mistakesOrWorsePerGame: number
}

/** Blunders and mistakes per Lichess speed. The rows' `games` add up to `games`. */
export interface SpeedBreakdown extends Breakdown<SpeedRow> {
  /** Analysed games. */
  games: number
}

/** The counts and rates of some analysed games. */
export interface GameGroupNumbers {
  games: number
  blunders: number
  mistakes: number
  mistakesOrWorse: number
  /** 0 when the group has no games. */
  blundersPerGame: number
  /** 0 when the group has no games. */
  mistakesOrWorsePerGame: number
}

/** Consecutive analysed games with a known date, in date order. */
export interface TrendGroup extends GameGroupNumbers {
  /** For example "games-11-20". */
  key: string
  /** For example "Games 11 to 20". */
  label: string
  /** Position of the group's first game among the analysed games in date order, starting at 1. */
  firstGame: number
  lastGame: number
  /** True when the group has fewer games than the group size. Only the last group can be partial. */
  partial: boolean
  /** Start time of the group's earliest game. */
  from: number
  /** Start time of the group's latest game. */
  to: number
}

/** How one kind of mistake develops over the trend groups. */
export interface LabelTrend {
  key: string
  label: string
  /** Blunders plus mistakes with this label over all groups. */
  total: number
  /** Blunders plus mistakes with this label per group, in the order of `Trend.groups`. */
  counts: number[]
  /** `counts` divided by the games of each group. */
  perGame: number[]
}

/** The first games against the latest ones. */
export interface TrendComparison {
  /** The first `groupSize` analysed games. */
  first: GameGroupNumbers
  /**
   * The latest `groupSize` analysed games. These are the last games in date
   * order, so they differ from the last full group when a partial group follows it.
   */
  latest: GameGroupNumbers
}

/**
 * Blunders and mistakes per game over time, in groups of analysed games.
 * Games without a known date have no place in time and are left out.
 */
export interface Trend {
  groupSize: number
  /** Analysed games with a known date: the games the groups cover. */
  games: number
  /** Analysed games left out because their date is not known. */
  undatedGames: number
  /** Groups with `groupSize` games. */
  fullGroups: number
  /** Oldest first. Empty when no analysed game has a date. */
  groups: TrendGroup[]
  /** One entry per label that occurs, most frequent first, "Other" last. */
  labels: LabelTrend[]
  /** Present when there are at least two full groups, and never otherwise. */
  comparison?: TrendComparison
}

export type TrendDirection = 'down' | 'up' | 'flat'

/** One sentence for the top of the dashboard, with the numbers behind it. */
export type HeadlineItem =
  | {
      kind: 'top-label'
      text: string
      /** The label's key, for example "missed-capture". The first of `labels`. */
      label: string
      /** The keys of the labels named: one, or two that share the count. */
      labels: string[]
      /** Blunders plus mistakes with this label. */
      count: number
      /** All blunders plus mistakes. */
      total: number
    }
  | {
      kind: 'clock'
      text: string
      /** Blunders played with more than 2 minutes left. */
      withTime: number
      /** Blunders with a known clock. */
      known: number
    }
  | {
      kind: 'trend'
      text: string
      groupSize: number
      /** Blunders per game in the first games. */
      first: number
      /** Blunders per game in the latest games. */
      latest: number
      /** Blunders in the first games. */
      firstBlunders: number
      /** Blunders in the latest games. */
      latestBlunders: number
      /** From the unrounded rates. A change that is small in absolute and in relative terms is flat. */
      direction: TrendDirection
    }
  | {
      kind: 'not-enough-games'
      text: string
      /** Analysed games with a known date so far. */
      games: number
      /** Analysed games needed before a trend is shown. */
      needed: number
    }

/** Review cards of one drill kind. */
export interface DrillKindRow {
  key: DrillKind
  label: string
  cards: number
  /** Cards answered at least once. */
  answered: number
  /** Total answers. */
  answers: number
  /** Wrong answers. */
  lapses: number
  /** 1 minus lapses over answers, from 0 to 1. Absent when there are no answers. */
  successRate?: number
}

/** How the training is going. */
export interface TrainingStats {
  summary: CardSummary
  /** One row per drill kind, in a fixed order, also for kinds without cards. */
  kinds: DrillKindRow[]
  /** Total answers over all cards. */
  answers: number
  lapses: number
  /** Over all cards. Absent when there are no answers. */
  successRate?: number
  /** Cards last answered within the 7 days up to `now`. */
  reviewedLast7Days: number
}

/** Everything the dashboard shows. */
export interface DashboardStats {
  overview: Overview
  byLabel: Breakdown
  byPhase: Breakdown
  bySpeed: SpeedBreakdown
  byMoveNumber: Breakdown
  byClock: Breakdown
  trend: Trend
  headline: HeadlineItem[]
  training: TrainingStats
}
