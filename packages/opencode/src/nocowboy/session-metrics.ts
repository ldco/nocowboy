/**
 * Session Metrics — сбор метрик по сессиям.
 *
 * Сохраняет в SQLite: tool_counts (JSON), token_usage, длительность, агенты.
 * Вызывается в onSessionEnded.
 */

import { join, isAbsolute, resolve } from "path"
import { homedir } from "os"
import fs from "fs"
import { DevModeOutcome } from "@nocowboy/telemetry"
import { Global } from "@nocowboy/core/global"

interface SessionMetrics {
  sessionID: string
  title: string
  agent: string
  startTime: number
  endTime: number
  durationMs: number
  messageCount: number
  toolCallCount: number
  inputTokens: number
  outputTokens: number
}

const METRICS_TABLE = `
  CREATE TABLE IF NOT EXISTS session_metrics (
    session_id TEXT PRIMARY KEY,
    title TEXT,
    agent TEXT,
    start_time INTEGER,
    end_time INTEGER,
    duration_ms INTEGER,
    message_count INTEGER,
    tool_call_count INTEGER,
    input_tokens INTEGER,
    output_tokens INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  )
`

function getDb() {
  const { Database } = require("bun:sqlite") as typeof import("bun:sqlite")
  const dbPath = join(homedir(), ".local/share/nocowboy/storage/nocowboy.db")
  const db = new Database(dbPath)
  db.exec(METRICS_TABLE)
  return db
}

/**
 * Save session metrics to the database.
 */
export function saveMetrics(metrics: SessionMetrics): void {
  try {
    const db = getDb()
    try {
      db.prepare(`
        INSERT OR REPLACE INTO session_metrics 
        (session_id, title, agent, start_time, end_time, duration_ms, message_count, tool_call_count, input_tokens, output_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        metrics.sessionID,
        metrics.title,
        metrics.agent,
        metrics.startTime,
        metrics.endTime,
        metrics.durationMs,
        metrics.messageCount,
        metrics.toolCallCount,
        metrics.inputTokens,
        metrics.outputTokens,
      )
    } finally {
      db.close()
    }
  } catch {
    // Metrics are non-critical — silently ignore errors
  }
}

/**
 * Получить агрегированные метрики для дашборда.
 */
export function getAggregatedMetrics(): {
  totalSessions: number
  totalTokens: number
  totalDuration: number
  avgTokensPerSession: number
  topTools: string
} {
  try {
    const db = getDb()
    try {
      const total = db.query("SELECT COUNT(*) as cnt FROM session_metrics").get() as { cnt: number }
      const tokens = db.query("SELECT COALESCE(SUM(input_tokens + output_tokens), 0) as t FROM session_metrics").get() as { t: number }
      const duration = db.query("SELECT COALESCE(SUM(duration_ms), 0) as d FROM session_metrics").get() as { d: number }

      return {
        totalSessions: total.cnt,
        totalTokens: tokens.t,
        totalDuration: duration.d,
        avgTokensPerSession: total.cnt > 0 ? Math.round(tokens.t / total.cnt) : 0,
        topTools: JSON.stringify([]),
      }
    } finally {
      db.close()
    }
  } catch {
    return { totalSessions: 0, totalTokens: 0, totalDuration: 0, avgTokensPerSession: 0, topTools: "[]" }
  }
}


// ---------------------------------------------------------------------------
// Developer mode (NOCOWBOY_DEV_MODE)
//
// Measures where models actually break on tool calling. Every finished model
// step (one "turn") is classified as clean / loose / no-call / malformed and
// appended to a JSONL stream. `stats.json` is a derived aggregate that is
// replaced atomically (write temp file + rename), so an interrupted write can
// never corrupt the events that were already appended.
//
// Nothing here runs unless the caller passes `enabled: true` (the caller reads
// RuntimeFlags.devMode). Read paths (`readDevModeStats`) still work with the
// flag off so `/stats-dev` can inspect files written by an earlier session.
// ---------------------------------------------------------------------------

const DEV_ROOT_SEGMENTS = ["dev"] as const
export const DEV_MODE_EVENTS_FILE = "events.jsonl"
export const DEV_MODE_STATS_FILE = "stats.json"
const RECENT_PARSE_ERROR_LIMIT = 20

export type DevModeTurnSignals = {
  /** `tool-input-start` events: the model began emitting tool arguments. */
  starts: number
  /** `tool-call` events: arguments parsed into a call. */
  calls: number
  /** Calls the AI SDK flagged `invalid` (unparseable / unknown tool). */
  invalidCalls: number
  /** Calls that parsed but failed during execution. */
  failedCalls: number
  /** `tool-result` events observed before the step ended. */
  results: number
  /** `tool-output-denied` events (user/permission rejected the call). */
  denied: number
}

export type DevModeParseError = {
  time: number
  providerID: string
  modelID: string
  family: string
  tool?: string
  error: string
}

export type DevModeOutcomeCounts = {
  clean: number
  loose: number
  "no-call": number
  malformed: number
}

export type DevModeAggregate = {
  turns: number
  toolCalls: number
  successfulToolCalls: number
  /** successfulToolCalls / toolCalls, 0 when no calls were made. */
  successRate: number
  outcomes: DevModeOutcomeCounts
}

export type DevModeStats = {
  version: 1
  updatedAt: number | null
  /** Size of events.jsonl after the last aggregate; a mismatch triggers rebuild. */
  jsonlBytes: number
  totals: DevModeAggregate
  families: Record<string, DevModeAggregate>
  recentParseErrors: DevModeParseError[]
}

export type DevModeTurnEvent = {
  type: "turn"
  time: number
  sessionID: string
  providerID: string
  modelID: string
  family: string
  outcome: DevModeOutcome
  toolCalls: number
  successfulToolCalls: number
  failedToolCalls: number
  parseErrors: { tool?: string; error: string }[]
}

/** Minimal filesystem surface so tests can simulate an interrupted write. */
export type DevModeIo = {
  mkdirSync(dir: string, options: { recursive: true }): void
  appendFileSync(file: string, data: string): void
  readFileSync(file: string, encoding: "utf8"): string
  writeFileSync(file: string, data: string): void
  renameSync(from: string, to: string): void
  statSync(file: string): { size: number }
  existsSync(file: string): boolean
  rmSync(file: string, options?: { force?: boolean }): void
}

const nodeIo: DevModeIo = {
  mkdirSync: (dir, options) => fs.mkdirSync(dir, options),
  appendFileSync: (file, data) => fs.appendFileSync(file, data, "utf8"),
  readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
  writeFileSync: (file, data) => fs.writeFileSync(file, data, "utf8"),
  renameSync: (from, to) => fs.renameSync(from, to),
  statSync: (file) => ({ size: fs.statSync(file).size }),
  existsSync: (file) => fs.existsSync(file),
  rmSync: (file, options) => fs.rmSync(file, options),
}

function emptyOutcomeCounts(): DevModeOutcomeCounts {
  return { clean: 0, loose: 0, "no-call": 0, malformed: 0 }
}

export function emptyDevModeAggregate(): DevModeAggregate {
  return {
    turns: 0,
    toolCalls: 0,
    successfulToolCalls: 0,
    successRate: 0,
    outcomes: emptyOutcomeCounts(),
  }
}

export function emptyDevModeStats(): DevModeStats {
  return {
    version: 1,
    updatedAt: null,
    jsonlBytes: 0,
    totals: emptyDevModeAggregate(),
    families: {},
    recentParseErrors: [],
  }
}

/**
 * Model-family bucketing for the UI. Chinese families come first because the
 * feature exists to measure DeepSeek/Kimi/Qwen/GLM tool-calling reliability.
 */
export function modelFamily(input: { providerID: string; modelID: string }): string {
  const value = `${input.providerID}/${input.modelID}`.toLowerCase()
  const families: [RegExp, string][] = [
    [/deepseek/, "deepseek"],
    [/kimi|moonshot/, "kimi"],
    [/qwen/, "qwen"],
    [/glm|zhipu|chatglm/, "glm"],
    [/claude|anthropic/, "claude"],
    [/gemini|google/, "gemini"],
    [/gpt|openai|codex|(^|[^a-z])o[1-4]([^0-9]|$)/, "gpt"],
    [/llama|meta-llama/, "llama"],
    [/mistral|mixtral|codestral/, "mistral"],
  ]
  for (const [pattern, family] of families) {
    if (pattern.test(value)) return family
  }
  return "other"
}

/**
 * Classification rules, derived from the AI SDK `fullStream` events the
 * processor already observes:
 *
 *   malformed — invalid call (`tool-call.invalid === true`) or a tool input
 *               stream that started but never produced a parsed `tool-call`.
 *   no-call   — no tool input was started and no call was parsed.
 *   loose     — calls parsed, but at least one failed to execute / was denied /
 *               had not produced a result when the step ended.
 *   clean     — calls parsed and every one produced a result.
 */
export function classifyDevTurn(signals: DevModeTurnSignals): DevModeOutcome {
  if (signals.invalidCalls > 0 || signals.starts > signals.calls) return DevModeOutcome.Malformed
  if (signals.calls === 0) return DevModeOutcome.NoCall
  if (signals.failedCalls + signals.denied > 0) return DevModeOutcome.Loose
  if (signals.results < signals.calls) return DevModeOutcome.Loose
  return DevModeOutcome.Clean
}

function successfulCalls(signals: DevModeTurnSignals): number {
  return Math.max(0, signals.calls - signals.invalidCalls - signals.failedCalls - signals.denied)
}

function resolveDevRoot(input: { root?: string; configPath?: string; projectDir?: string }): string {
  if (input.root) return input.root
  if (input.configPath) {
    return isAbsolute(input.configPath) ? input.configPath : resolve(input.projectDir ?? process.cwd(), input.configPath)
  }
  return join(Global.Path.data, ...DEV_ROOT_SEGMENTS)
}

function devPaths(root: string) {
  return {
    root,
    events: join(root, DEV_MODE_EVENTS_FILE),
    stats: join(root, DEV_MODE_STATS_FILE),
  }
}

function readStatsFile(file: string, io: DevModeIo): DevModeStats | undefined {
  try {
    if (!io.existsSync(file)) return undefined
    const parsed = JSON.parse(io.readFileSync(file, "utf8")) as Partial<DevModeStats>
    if (
      parsed?.version !== 1 ||
      !parsed.totals ||
      typeof parsed.totals.turns !== "number" ||
      typeof parsed.totals.toolCalls !== "number" ||
      typeof parsed.totals.successfulToolCalls !== "number" ||
      typeof parsed.totals.successRate !== "number" ||
      !parsed.totals.outcomes ||
      typeof parsed.totals.outcomes !== "object" ||
      typeof parsed.jsonlBytes !== "number" ||
      !parsed.families ||
      typeof parsed.families !== "object" ||
      Array.isArray(parsed.families) ||
      !Array.isArray(parsed.recentParseErrors)
    ) {
      return undefined
    }
    return parsed as DevModeStats
  } catch {
    return undefined
  }
}

function parseEventLines(text: string): DevModeTurnEvent[] {
  const events: DevModeTurnEvent[] = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as Partial<DevModeTurnEvent>
      if (value?.type === "turn" && typeof value.outcome === "string" && typeof value.family === "string") {
        events.push(value as DevModeTurnEvent)
      }
    } catch {
      // A crash can leave a partial final line; already appended lines stay valid.
    }
  }
  return events
}

function applyEvent(stats: DevModeStats, event: DevModeTurnEvent): DevModeStats {
  const apply = (aggregate: DevModeAggregate) => {
    aggregate.turns += 1
    aggregate.toolCalls += event.toolCalls
    aggregate.successfulToolCalls += event.successfulToolCalls
    aggregate.successRate = aggregate.toolCalls > 0 ? aggregate.successfulToolCalls / aggregate.toolCalls : 0
    if (event.outcome in aggregate.outcomes) {
      aggregate.outcomes[event.outcome as keyof DevModeOutcomeCounts] += 1
    }
  }
  apply(stats.totals)
  stats.families[event.family] ??= emptyDevModeAggregate()
  apply(stats.families[event.family])
  if (event.parseErrors.length > 0) {
    const next = event.parseErrors.map((item) => ({
      time: event.time,
      providerID: event.providerID,
      modelID: event.modelID,
      family: event.family,
      tool: item.tool,
      error: item.error,
    }))
    stats.recentParseErrors = [...next, ...stats.recentParseErrors].slice(0, RECENT_PARSE_ERROR_LIMIT)
  }
  stats.updatedAt = event.time
  return stats
}

function aggregateEvents(events: DevModeTurnEvent[]): DevModeStats {
  const stats = emptyDevModeStats()
  for (const event of events) applyEvent(stats, event)
  return stats
}

function atomicWrite(file: string, data: string, io: DevModeIo): void {
  const temp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    io.writeFileSync(temp, data)
    io.renameSync(temp, file)
  } catch (error) {
    try {
      io.rmSync(temp, { force: true })
    } catch {
      // The temp file may never have been created.
    }
    throw error
  }
}

export type DevModeRecordInput = {
  /** Caller must pass RuntimeFlags.devMode; false means zero I/O. */
  enabled: boolean
  sessionID: string
  providerID: string
  modelID: string
  outcome: DevModeOutcome
  signals: DevModeTurnSignals
  parseErrors?: { tool?: string; error: string }[]
  /** Optional per-project directory from config `dev_mode.path`. */
  configPath?: string
  /** Base for a relative configPath (the project directory). */
  projectDir?: string
  /** Test-only explicit directory; overrides config/global resolution. */
  root?: string
  /** Test-only filesystem injection. */
  io?: Partial<DevModeIo>
  /** Test-only clock. */
  now?: number
}

function recordEnabled(input: DevModeRecordInput, io: DevModeIo): void {
  const paths = devPaths(resolveDevRoot(input))
  io.mkdirSync(paths.root, { recursive: true })
  const family = modelFamily(input)
  const time = input.now ?? Date.now()
  const event: DevModeTurnEvent = {
    type: "turn",
    time,
    sessionID: input.sessionID,
    providerID: input.providerID,
    modelID: input.modelID,
    family,
    outcome: input.outcome,
    toolCalls: input.signals.calls,
    successfulToolCalls: successfulCalls(input.signals),
    failedToolCalls: input.signals.failedCalls + input.signals.denied,
    parseErrors: input.parseErrors ?? [],
  }

  const previous = readStatsFile(paths.stats, io)
  const sizeBefore = io.existsSync(paths.events) ? io.statSync(paths.events).size : 0

  io.appendFileSync(paths.events, `${JSON.stringify(event)}\n`)
  const sizeAfter = io.statSync(paths.events).size

  const stats =
    previous && previous.jsonlBytes === sizeBefore
      ? applyEvent(previous, event)
      : aggregateEvents(parseEventLines(io.existsSync(paths.events) ? io.readFileSync(paths.events, "utf8") : ""))
  stats.jsonlBytes = sizeAfter
  atomicWrite(paths.stats, `${JSON.stringify(stats, null, 2)}\n`, io)
}

/**
 * Append one turn and refresh `stats.json`. Never throws: developer mode
 * statistics must never break a session. A failed aggregate write leaves the
 * previous `stats.json` untouched; the next read rebuilds from JSONL.
 */
export function recordDevTurn(input: DevModeRecordInput): void {
  if (!input.enabled) return
  const io: DevModeIo = { ...nodeIo, ...input.io }
  try {
    recordEnabled(input, io)
  } catch {
    // Non-critical local diagnostics — a crash or permissions problem must not
    // abort the model turn. events.jsonl is the source of truth for recovery.
  }
}

export type DevModeReadInput = {
  configPath?: string
  projectDir?: string
  root?: string
  io?: Partial<DevModeIo>
}

/** Read the aggregate without requiring the flag (for `/stats-dev`). */
export function readDevModeStats(input: DevModeReadInput = {}): DevModeStats {
  const io: DevModeIo = { ...nodeIo, ...input.io }
  try {
    const paths = devPaths(resolveDevRoot(input))
    const stored = readStatsFile(paths.stats, io)
    const eventsExists = io.existsSync(paths.events)
    if (!stored && !eventsExists) return emptyDevModeStats()
    const size = eventsExists ? io.statSync(paths.events).size : 0
    if (stored && stored.jsonlBytes === size) return stored
    if (!eventsExists) return stored ?? emptyDevModeStats()
    const rebuilt = aggregateEvents(parseEventLines(io.readFileSync(paths.events, "utf8")))
    rebuilt.jsonlBytes = size
    return rebuilt
  } catch {
    // The panel must render even if the dev directory is unreadable.
    return emptyDevModeStats()
  }
}

export type StatsDevFamilyView = {
  family: string
  turns: number
  calls: number
  successfulCalls: number
  share: number
}

export type StatsDevViewModel = {
  collecting: boolean
  turns: number
  toolCalls: number
  successfulToolCalls: number
  share: number
  outcomes: DevModeOutcomeCounts
  families: StatsDevFamilyView[]
  recentParseErrors: DevModeParseError[]
}

/** Pure view model for the `/stats-dev` panel. */
export function buildStatsDevView(
  stats: DevModeStats,
  options: { collecting?: boolean } = {},
): StatsDevViewModel {
  return {
    collecting: options.collecting ?? false,
    turns: stats.totals.turns,
    toolCalls: stats.totals.toolCalls,
    successfulToolCalls: stats.totals.successfulToolCalls,
    share: stats.totals.successRate,
    outcomes: stats.totals.outcomes,
    families: Object.entries(stats.families)
      .map(([family, aggregate]) => ({
        family,
        turns: aggregate.turns,
        calls: aggregate.toolCalls,
        successfulCalls: aggregate.successfulToolCalls,
        share: aggregate.successRate,
      }))
      .sort((a, b) => b.turns - a.turns || a.family.localeCompare(b.family)),
    recentParseErrors: stats.recentParseErrors,
  }
}

/** True when NOCOWBOY_DEV_MODE is set in the current process (UI indicator). */
export function devModeEnvEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.NOCOWBOY_DEV_MODE?.trim().toLowerCase()
  return value === "1" || value === "true" || value === "yes"
}
