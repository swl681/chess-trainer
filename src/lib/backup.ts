/**
 * The backup file: one JSON document with everything the app cannot work out
 * again by itself. This module makes the text of such a file and reads it
 * back. Writing the records into the browser is `GameStore.restore`.
 *
 * A file that is read back is untrusted input. Every record is checked field
 * by field against what the app itself can have stored, and copied into a new
 * object that holds the known fields only. Nothing else in the file gets any
 * further, so an unknown field, a `__proto__` key or a value of the wrong
 * type never reaches the storage. One bad record refuses the whole file.
 *
 * The same checks run when a backup is made. A stored record that would not
 * pass is left out and counted, so that every file the app writes can also be
 * restored.
 *
 * The file looks like this (format version 1):
 *
 *     { format, version, exportedAt, settings, games: [{ game, analysis?, mistakes, cards }] }
 *
 * A new optional field on a stored record needs an entry in the shapes below
 * (the compiler asks for it) and no new version: older files simply lack it.
 * Raise `BACKUP_VERSION` only when an older app would misread the file.
 */
import { knownLabels } from './analysis/mistakeDetails'
import type { MoveEval, PlayerInfo, StoredGame } from './game'
import type { PositionEval } from './analysis/types'
import { LATEST_GAP_TIME, MAX_GAPS, type ImportGap } from './importGaps'
import { MAX_ONGOING, MAX_STATES, type ImportState, type OngoingGame } from './importState'
import type { LabelledMistake, StoredAnalysis, StoredMistake } from './store'
import type { ReviewCard } from './training/types'

/** Marks a file as a backup of this app. */
export const BACKUP_FORMAT = 'chess-trainer-backup'

/** The version of the file format that this app writes, and the newest it can read. */
export const BACKUP_VERSION = 1

/** One game with everything that belongs to it. */
export interface BackupGame {
  game: StoredGame
  analysis?: StoredAnalysis
  /** The flagged moves found by `analysis`. Empty without one. */
  mistakes: StoredMistake[]
  cards: ReviewCard[]
}

/** The settings that a backup carries. Everything else is worked out again. */
export interface BackupSettings {
  username?: string
  /** The version of the rules behind the mistake labels, see `DETAILS_VERSION`. */
  detailsVersion?: string
  /** Spans of time whose games were not downloaded yet, see `ImportGap`. */
  importGaps?: ImportGap[]
  /** What the imports have covered for each player. Absent in backups made before this was kept. */
  importStates?: ImportState[]
}

/** The checked content of a backup. */
export interface Backup {
  /** When the backup was made, in milliseconds since the epoch. */
  exportedAt: number
  settings: BackupSettings
  games: BackupGame[]
}

/** Everything a backup is made from, as `GameStore.readBackupRecords` reads it. */
export interface BackupRecords {
  games: StoredGame[]
  analyses: StoredAnalysis[]
  mistakes: StoredMistake[]
  cards: ReviewCard[]
  settings: BackupSettings
}

export type BackupErrorKind = 'not-a-backup' | 'damaged' | 'newer'

const MESSAGES: Record<BackupErrorKind, string> = {
  'not-a-backup': 'This file is not a backup of this app, or it is not complete. Nothing was changed.',
  damaged: 'This backup is damaged, so it cannot be restored. Nothing was changed.',
  newer:
    'This backup was made by a newer version of the app. Reload this page to get the newest version, then try again. Nothing was changed.',
}

/** Why a file was refused. The message is for the user and holds nothing from the file. */
export class BackupError extends Error {
  readonly kind: BackupErrorKind

  constructor(kind: BackupErrorKind, detail?: string) {
    super(MESSAGES[kind], detail === undefined ? undefined : { cause: detail })
    this.name = 'BackupError'
    this.kind = kind
  }
}

/** Checks a value and returns a clean copy of it, or throws. */
type Read<T> = (value: unknown) => T

/** One check per field. A field that is missing here does not compile. */
type Shape<T> = { [K in keyof T]-?: Read<T[K]> }

function refuse(what: string): never {
  throw new BackupError('damaged', what)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A field that the object itself has, so that nothing is read from a prototype. */
function own(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined
}

/** Reads the fields of `shape` and nothing else. Absent optional fields stay absent. */
function object<T>(shape: Shape<T>): Read<T> {
  const fields = Object.entries(shape) as [string, Read<unknown>][]
  return (value) => {
    if (!isObject(value)) refuse('object')
    const result: Record<string, unknown> = {}
    for (const [key, read] of fields) {
      const field = read(own(value, key))
      if (field !== undefined) result[key] = field
    }
    return result as T
  }
}

function optional<T>(read: Read<T>): Read<T | undefined> {
  return (value) => (value === undefined ? undefined : read(value))
}

function list<T>(read: Read<T>, max: number): Read<T[]> {
  return (value) => {
    if (!Array.isArray(value) || value.length > max) refuse('list')
    return value.map((entry) => read(entry))
  }
}

function text(max: number, pattern?: RegExp): Read<string> {
  return (value) => {
    if (typeof value !== 'string' || value.length > max || (pattern && !pattern.test(value))) refuse('text')
    return value
  }
}

function number(min: number, max: number): Read<number> {
  return (value) => {
    if (typeof value !== 'number' || !(value >= min && value <= max)) refuse('number')
    return value
  }
}

function integer(min: number, max: number): Read<number> {
  const read = number(min, max)
  return (value) => {
    const result = read(value)
    if (!Number.isInteger(result)) refuse('integer')
    return result
  }
}

const flag: Read<boolean> = (value) => (typeof value === 'boolean' ? value : refuse('flag'))

function oneOf<T extends string>(...values: T[]): Read<T> {
  return (value) => values.find((entry) => entry === value) ?? refuse('choice')
}

/** Lichess ids have 8 characters, uploads a hash (see `gameFromPgn`). */
const GAME_ID = /^(?:[A-Za-z0-9]{8}|pgn-[0-9a-f]{16})$/
/** One move, or `--` for a move that a PGN file leaves out. */
const SAN = /^(?:--|(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?)$/
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/
const FEN = /^[1-8pnbrqkPNBRQK/]+ [wb] (?:-|[KQkq]{1,4}) (?:-|[a-h][36]) \d{1,4} \d{1,4}$/

/** The dates a PGN file can hold: the years 0 to 9999. */
const gameTime = integer(Date.UTC(-1, 0, 1), Date.UTC(10000, 0, 1))
/** Moments recorded by this app. The end is far off, but a card due later would never come back. */
const moment = number(0, Date.UTC(2200, 0, 1))
/** More half-moves than a game can have. */
const PLIES = 20_000
const ply = integer(0, PLIES)
const uci = text(5, UCI)
const san = text(10, SAN)
const fen = text(120, FEN)
const count = integer(0, 1_000_000)
const centipawns = number(-1_000_000, 1_000_000)
const mateIn = integer(-10_000, 10_000)
const moveText: Read<string> = (value) => {
  const moves = text(10 * PLIES)(value)
  return moves.split(' ').every((move) => SAN.test(move)) ? moves : refuse('moves')
}
/** Names come from PGN files, where anything can be a name. They are only ever shown as text. */
const name = text(10_000)

const playerInfo = object<PlayerInfo>({ name, rating: optional(number(-Number.MAX_VALUE, Number.MAX_VALUE)) })

const storedGame = object<StoredGame>({
  id: text(20, GAME_ID),
  source: oneOf('lichess', 'pgn'),
  importedFor: optional(text(30, /^[a-z0-9][a-z0-9_-]+$/)),
  userColor: optional(oneOf('white', 'black')),
  white: playerInfo,
  black: playerInfo,
  result: oneOf('1-0', '0-1', '1/2-1/2', '*'),
  playedAt: gameTime,
  speed: optional(text(30, /^[A-Za-z]+$/)),
  rated: optional(flag),
  opening: optional(text(10_000)),
  moves: moveText,
  clocks: optional(list(number(-1e12, 1e12), PLIES)),
  clock: optional(object<NonNullable<StoredGame['clock']>>({ initial: number(0, 1e9), increment: number(0, 1e9) })),
  evals: optional(
    list(object<MoveEval>({ cp: optional(centipawns), mate: optional(mateIn), best: optional(uci) }), PLIES),
  ),
  division: optional(object<NonNullable<StoredGame['division']>>({ middle: optional(ply), end: optional(ply) })),
})

const positionEval = object<PositionEval>({
  cp: optional(centipawns),
  mate: optional(mateIn),
  best: optional(uci),
  pv: optional(list(uci, 1000)),
  depth: optional(integer(0, 1000)),
})

const storedAnalysis = object<StoredAnalysis>({
  gameId: text(20, GAME_ID),
  source: oneOf('lichess', 'engine'),
  depth: optional(integer(0, 1000)),
  evals: list(positionEval, PLIES + 1),
  analysedAt: moment,
  error: optional(text(10_000)),
  rules: optional(integer(0, 1_000_000)),
})

const labels: Read<LabelledMistake['labels']> = (value) => knownLabels(list(text(100), 100)(value))

const storedMistake = object<StoredMistake>({
  id: text(40),
  gameId: text(20, GAME_ID),
  playedAt: gameTime,
  ply,
  color: oneOf('w', 'b'),
  san,
  uci,
  fenBefore: fen,
  fenAfter: fen,
  evalBefore: positionEval,
  evalAfter: positionEval,
  bestMove: optional(uci),
  winChanceLoss: number(0, 1),
  severity: oneOf('inaccuracy', 'mistake', 'blunder'),
  missedMate: flag,
  allowedMate: flag,
  labels,
  phase: optional(oneOf('opening', 'middlegame', 'endgame')),
  clockSeconds: optional(number(-1e10, 1e10)),
})

/** `playedAt` is the start of the game, which some versions of the app copy onto the card. */
const reviewCard = object<ReviewCard & { playedAt?: number }>({
  id: text(60),
  kind: oneOf('find-better-move', 'spot-threat', 'safe-or-blunder'),
  gameId: text(20, GAME_ID),
  ply,
  dueAt: moment,
  intervalDays: number(0, 36_500),
  ease: number(0, 100),
  streak: count,
  lapses: count,
  reviews: count,
  createdAt: moment,
  lastReviewedAt: optional(moment),
  playedAt: optional(gameTime),
})

const gapTime = integer(0, LATEST_GAP_TIME)
const gapFields = object<ImportGap>({ user: text(30, /^[a-z0-9][a-z0-9_-]+$/), since: gapTime, until: gapTime })
const importGap: Read<ImportGap> = (value) => {
  const gap = gapFields(value)
  return gap.since <= gap.until ? gap : refuse('gap')
}

const importState: Read<ImportState> = (value) => {
  const state = object<ImportState>({
    user: text(30, /^[a-z0-9][a-z0-9_-]+$/),
    from: gapTime,
    to: gapTime,
    ongoing: list(object<OngoingGame>({ id: text(8, /^[A-Za-z0-9]{8}$/), createdAt: gapTime, missed: optional(flag) }), MAX_ONGOING),
    recheckFrom: optional(gapTime),
  })(value)
  if (state.from > state.to) refuse('import state')
  return state
}

const backupSettings = object<BackupSettings>({
  username: optional(text(10_000)),
  detailsVersion: optional(text(100)),
  importGaps: optional(list(importGap, MAX_GAPS)),
  importStates: optional(list(importState, MAX_STATES)),
})

/** Checks an analysis with its mistakes against the game they belong to. */
function readAnalysis(game: StoredGame, analysis: unknown, mistakes: unknown[]): [StoredAnalysis, StoredMistake[]] {
  const checked = storedAnalysis(analysis)
  const plies = game.moves.split(' ').length
  if (checked.gameId !== game.id) refuse('analysis of another game')
  if (checked.error === undefined && checked.evals.length !== plies + 1) refuse('number of evaluations')
  const seen = new Set<number>()
  const found = mistakes.map((value) => {
    const mistake = storedMistake(value)
    if (mistake.gameId !== game.id || mistake.id !== `${game.id}:${mistake.ply}`) refuse('mistake of another game')
    if (mistake.ply >= plies || (mistake.ply % 2 === 0 ? 'w' : 'b') !== mistake.color) refuse('mistake outside the game')
    if (seen.has(mistake.ply)) refuse('mistake twice')
    seen.add(mistake.ply)
    return mistake
  })
  return [checked, found]
}

function readCard(game: StoredGame, value: unknown): ReviewCard {
  const card = reviewCard(value)
  if (card.gameId !== game.id || card.id !== `${card.kind}:${game.id}:${card.ply}`) refuse('card of another game')
  if (card.ply >= game.moves.split(' ').length) refuse('card outside the game')
  if (card.streak > card.reviews || card.lapses > card.reviews) refuse('answers of a card')
  return card
}

function readGame(value: unknown): BackupGame {
  if (!isObject(value)) refuse('game')
  const game = storedGame(own(value, 'game'))
  const analysis = own(value, 'analysis')
  const mistakes = own(value, 'mistakes')
  const cards = own(value, 'cards')
  if (!Array.isArray(mistakes) || !Array.isArray(cards)) refuse('records of a game')
  const result: BackupGame = { game, mistakes: [], cards: cards.map((card) => readCard(game, card)) }
  if (new Set(result.cards.map((card) => card.id)).size !== cards.length) refuse('card twice')
  if (analysis !== undefined) [result.analysis, result.mistakes] = readAnalysis(game, analysis, mistakes)
  else if (mistakes.length > 0) refuse('mistakes without an analysis')
  return result
}

/**
 * Reads the text of a backup file. Returns its content only when every record
 * in it is valid, and throws a `BackupError` otherwise.
 */
export function parseBackup(content: string): Backup {
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    throw new BackupError('not-a-backup')
  }
  if (!isObject(raw) || own(raw, 'format') !== BACKUP_FORMAT) throw new BackupError('not-a-backup')
  const version = own(raw, 'version')
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) refuse('version')
  if (version > BACKUP_VERSION) throw new BackupError('newer')

  const exportedAt = moment(own(raw, 'exportedAt'))
  const settings = backupSettings(own(raw, 'settings') ?? {})
  const games = own(raw, 'games')
  if (!Array.isArray(games)) refuse('games')
  const checked = games.map(readGame)
  if (new Set(checked.map((entry) => entry.game.id)).size !== checked.length) refuse('game twice')
  return { exportedAt, settings, games: checked }
}

/** The text of a new backup file. */
export interface BuiltBackup {
  text: string
  /** Games in the backup. */
  games: number
  /** Stored records that are damaged and were left out: games, analyses and cards. */
  leftOut: number
}

function group<T extends { gameId: string }>(records: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const record of records) {
    const found = groups.get(record.gameId)
    if (found) found.push(record)
    else groups.set(record.gameId, [record])
  }
  return groups
}

/** Makes the text of a backup file. Records that belong to no stored game are not kept. */
export function buildBackup(records: BackupRecords, now: number): BuiltBackup {
  const analyses = new Map(records.analyses.map((analysis) => [analysis.gameId, analysis]))
  const mistakes = group(records.mistakes)
  const cards = group(records.cards)
  let leftOut = 0
  /** The checked record, or nothing when the stored one is damaged. */
  const attempt = <T>(read: () => T): T | undefined => {
    try {
      return read()
    } catch (error) {
      if (!(error instanceof BackupError)) throw error
      leftOut++
      return undefined
    }
  }

  const games: BackupGame[] = []
  for (const stored of records.games) {
    const game = attempt(() => storedGame(stored))
    if (!game) continue
    const entry: BackupGame = { game, mistakes: [], cards: [] }
    const analysis = analyses.get(game.id)
    if (analysis) {
      const found = attempt(() => readAnalysis(game, analysis, mistakes.get(game.id) ?? []))
      if (found) [entry.analysis, entry.mistakes] = found
    }
    for (const stored of cards.get(game.id) ?? []) {
      const card = attempt(() => readCard(game, stored))
      if (card) entry.cards.push(card)
    }
    games.push(entry)
  }
  const settings = attempt(() => backupSettings(records.settings)) ?? {}
  const text = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now, settings, games })
  return { text, games: games.length, leftOut }
}

/** The name of a backup file made at `now`, with the local date. */
export function backupFileName(now: number): string {
  const date = new Date(now)
  const two = (value: number) => String(value).padStart(2, '0')
  return `chess-trainer-backup-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}.json`
}
