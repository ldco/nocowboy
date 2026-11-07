/**
 * Deterministic agent progress detection.
 *
 * The existing watchdogs (`subagent-hang-watchdog`, `stream-stall-idle-timeout`)
 * catch silence: a process that stops responding or a provider that stops
 * streaming. They do not catch an agent that keeps talking but stops moving
 * work — no successful tool calls, no file changes, no task status changes —
 * while the session burns tokens.
 *
 * This module is the pure detector for that second class. It has no bus, no
 * filesystem and no clock of its own: callers push facts (`mark`, `beginTool`,
 * …) and read a snapshot. That keeps every rule testable with a fake clock.
 *
 * Facts that count as progress:
 *   - a successful tool call (`mark("tool")`, `beginTool`/`endTool(ok)`);
 *   - a file edit (`mark("edit")`);
 *   - a git diff change (`mark("git")`);
 *   - a task status change (`mark("status")`).
 *
 * A long single tool call is progress while it is in flight: the state stays
 * `working` even past the stall threshold, and `heartbeat` keeps its activity
 * clock honest. Waiting for the user (permission prompt, question) is
 * `waiting`, never `stalled`. A dead process is `zombie`. Repeated identical
 * progress facts inside the loop window are `loop`.
 */

export type ProgressSource = "start" | "tool" | "edit" | "git" | "status" | "heartbeat"

/** Problems-view states, most urgent first. */
export type AgentState = "working" | "waiting" | "stalled" | "loop" | "zombie"

export const AGENT_STATE_ORDER: readonly AgentState[] = ["working", "waiting", "stalled", "loop", "zombie"]

/** The subset of states that are actual problems, derived from the full order. */
export type ProblemState = Exclude<AgentState, "working">

export function isProblemState(state: AgentState): state is ProblemState {
  return state !== "working"
}

/**
 * States the Problems tab reports, in the same urgency order as
 * `AGENT_STATE_ORDER`. Healthy `working` sessions belong to the Activity tab,
 * so they are deliberately absent here.
 */
export const PROBLEM_STATE_ORDER: readonly ProblemState[] = AGENT_STATE_ORDER.filter(isProblemState)

export type ProgressConfig = {
  /** No progress for this long (and no tool in flight, no wait) means stalled. */
  stallMs: number
  /** Consecutive identical facts that make a loop. */
  loopRepeats: number
  /** How far back the repeated facts may start. */
  loopWindowMs: number
}

export const DEFAULT_PROGRESS_CONFIG: ProgressConfig = {
  stallMs: 600_000,
  loopRepeats: 5,
  loopWindowMs: 600_000,
}

/** Lower than a second is never a real unit of work and would flap on every tick. */
export const MIN_STALL_MS = 1_000
export const MAX_STALL_MS = 86_400_000
export const MIN_LOOP_REPEATS = 2
export const MAX_LOOP_REPEATS = 100
export const MIN_LOOP_WINDOW_MS = 1_000
export const MAX_LOOP_WINDOW_MS = 86_400_000

/** The config-file shape (`progress` block in nocowboy.json). */
export type ProgressConfigInput = {
  stall_ms?: number | null
  loop_repeats?: number | null
  loop_window_ms?: number | null
}

function bounded(value: number | null | undefined, fallback: number, field: string, min: number, max: number): number {
  if (value === undefined || value === null) return fallback
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${field} must be an integer between ${min} and ${max}; got ${String(value)}`)
  }
  return value
}

/**
 * Validate the user-facing config. Invalid values throw instead of silently
 * producing a detector that can never trip or trips on every tick. This is the
 * single place the config boundaries are defined.
 */
export function resolveProgressConfig(input?: ProgressConfigInput): ProgressConfig {
  return {
    stallMs: bounded(input?.stall_ms, DEFAULT_PROGRESS_CONFIG.stallMs, "progress.stall_ms", MIN_STALL_MS, MAX_STALL_MS),
    loopRepeats: bounded(
      input?.loop_repeats,
      DEFAULT_PROGRESS_CONFIG.loopRepeats,
      "progress.loop_repeats",
      MIN_LOOP_REPEATS,
      MAX_LOOP_REPEATS,
    ),
    loopWindowMs: bounded(
      input?.loop_window_ms,
      DEFAULT_PROGRESS_CONFIG.loopWindowMs,
      "progress.loop_window_ms",
      MIN_LOOP_WINDOW_MS,
      MAX_LOOP_WINDOW_MS,
    ),
  }
}

export type AgentProgressView = {
  id: string
  label: string
  teamID?: string
  state: AgentState
  /** Milliseconds since the last progress fact (0 while a tool is in flight). */
  idleMs: number
  source?: ProgressSource
  detail?: string
  waitingReason?: string
  /** Time of the last progress fact. */
  since: number
}

type AgentRecord = {
  id: string
  label: string
  teamID?: string
  lastProgressAt: number
  source?: ProgressSource
  detail?: string
  waitingReason?: string
  dead: boolean
  inFlight: number
  /** Consecutive identical fact fingerprint. */
  fingerprint?: string
  repeats: number
  repeatSince?: number
}

export type ProgressDetectorOptions = {
  now?: () => number
  config?: Partial<ProgressConfig>
}

/**
 * In-memory progress state for every active agent. Callers are expected to
 * `remove` agents that leave the active set so the map cannot grow forever.
 */
export class ProgressDetector {
  readonly config: ProgressConfig
  private readonly now: () => number
  private readonly records = new Map<string, AgentRecord>()

  constructor(options: ProgressDetectorOptions = {}) {
    this.now = options.now ?? Date.now
    this.config = {
      stallMs: options.config?.stallMs ?? DEFAULT_PROGRESS_CONFIG.stallMs,
      loopRepeats: options.config?.loopRepeats ?? DEFAULT_PROGRESS_CONFIG.loopRepeats,
      loopWindowMs: options.config?.loopWindowMs ?? DEFAULT_PROGRESS_CONFIG.loopWindowMs,
    }
  }

  register(id: string, options: { label?: string; teamID?: string; at?: number } = {}): AgentProgressView {
    const at = options.at ?? this.now()
    const existing = this.records.get(id)
    if (existing) {
      if (options.label !== undefined) existing.label = options.label
      if (options.teamID !== undefined) existing.teamID = options.teamID
      return this.view(existing, at)
    }
    const record: AgentRecord = {
      id,
      label: options.label ?? id,
      teamID: options.teamID,
      lastProgressAt: at,
      source: "start",
      dead: false,
      inFlight: 0,
      repeats: 0,
    }
    this.records.set(id, record)
    return this.view(record, at)
  }

  has(id: string): boolean {
    return this.records.has(id)
  }

  remove(id: string): void {
    this.records.delete(id)
  }

  clear(): void {
    this.records.clear()
  }

  /**
   * Record a progress fact. `detail` is the loop fingerprint: the same detail
   * repeated `loopRepeats` times inside `loopWindowMs` is a loop, not progress.
   */
  mark(id: string, source: ProgressSource, detail?: string, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    this.observe(record, source, detail, at)
    return this.view(record, at)
  }

  /** Begin a tool call. The call is progress until it ends, however long it runs. */
  beginTool(id: string, signature: string, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    record.inFlight++
    this.observe(record, "tool", signature, at)
    return this.view(record, at)
  }

  /**
   * Keep a long tool call honest without counting it as a new progress fact.
   * Used by the periodic tool heartbeat so the clock does not age out under a
   * genuinely busy process.
   */
  heartbeat(id: string, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    record.lastProgressAt = Math.max(record.lastProgressAt, at)
    record.source = "heartbeat"
    return this.view(record, at)
  }

  /** End a tool call. Only a successful call is a progress fact. */
  endTool(id: string, ok: boolean, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    record.inFlight = Math.max(0, record.inFlight - 1)
    if (ok) {
      record.lastProgressAt = Math.max(record.lastProgressAt, at)
      record.source = "tool"
    }
    return this.view(record, at)
  }

  markEdit(id: string, file: string, at = this.now()): AgentProgressView {
    return this.mark(id, "edit", `edit:${file}`, at)
  }

  markGitChange(id: string, fingerprint: string, at = this.now()): AgentProgressView {
    return this.mark(id, "git", `git:${fingerprint}`, at)
  }

  markTaskStatus(id: string, taskID: string, status: string, at = this.now()): AgentProgressView {
    return this.mark(id, "status", `status:${taskID}:${status}`, at)
  }

  /** The agent is blocked on the human (permission prompt, question). */
  markWaiting(id: string, reason: string): AgentProgressView {
    const record = this.ensure(id, this.now())
    record.waitingReason = reason
    return this.view(record)
  }

  /**
   * Clear a wait. The wait itself was not the agent's fault, so the threshold
   * starts fresh instead of immediately declaring the agent stalled.
   */
  clearWaiting(id: string, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    record.waitingReason = undefined
    record.lastProgressAt = Math.max(record.lastProgressAt, at)
    return this.view(record, at)
  }

  /** The agent's process is gone. Zombie wins over every other state. */
  markProcessDead(id: string, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    record.dead = true
    return this.view(record, at)
  }

  markProcessAlive(id: string, at = this.now()): AgentProgressView {
    const record = this.ensure(id, at)
    record.dead = false
    return this.view(record, at)
  }

  get(id: string, at = this.now()): AgentProgressView | undefined {
    const record = this.records.get(id)
    return record ? this.view(record, at) : undefined
  }

  /** Snapshot every registered agent, urgent states first. Pure read. */
  views(at = this.now()): AgentProgressView[] {
    return [...this.records.values()]
      .map((record) => this.view(record, at))
      .sort((a, b) => {
        const state = AGENT_STATE_ORDER.indexOf(a.state) - AGENT_STATE_ORDER.indexOf(b.state)
        if (state !== 0) return state
        return b.idleMs - a.idleMs
      })
  }

  private ensure(id: string, at: number): AgentRecord {
    const existing = this.records.get(id)
    if (existing) return existing
    this.register(id, { at })
    return this.records.get(id)!
  }

  private observe(record: AgentRecord, source: ProgressSource, detail: string | undefined, at: number): void {
    // Replayed history may arrive out of order; progress never moves backwards.
    record.lastProgressAt = Math.max(record.lastProgressAt, at)
    record.source = source
    record.detail = detail
    if (detail === undefined) {
      record.fingerprint = undefined
      record.repeats = 0
      record.repeatSince = undefined
      return
    }
    if (detail === record.fingerprint) {
      record.repeats++
    } else {
      record.fingerprint = detail
      record.repeats = 1
      record.repeatSince = at
    }
  }

  private isLoop(record: AgentRecord, at: number): boolean {
    if (record.fingerprint === undefined || record.repeats < this.config.loopRepeats) return false
    if (record.repeatSince === undefined) return false
    return at - record.repeatSince <= this.config.loopWindowMs
  }

  private state(record: AgentRecord, at: number): AgentState {
    if (record.dead) return "zombie"
    if (record.waitingReason !== undefined) return "waiting"
    // A tool in flight IS progress. Its own watchdog owns the runaway case.
    if (record.inFlight > 0) return "working"
    if (this.isLoop(record, at)) return "loop"
    if (at - record.lastProgressAt >= this.config.stallMs) return "stalled"
    return "working"
  }

  private view(record: AgentRecord, at = this.now()): AgentProgressView {
    const state = this.state(record, at)
    const idleMs = record.inFlight > 0 || state === "waiting" ? 0 : Math.max(0, at - record.lastProgressAt)
    return {
      id: record.id,
      label: record.label,
      ...(record.teamID !== undefined ? { teamID: record.teamID } : {}),
      state,
      idleMs,
      ...(record.source !== undefined ? { source: record.source } : {}),
      ...(record.detail !== undefined ? { detail: record.detail } : {}),
      ...(record.waitingReason !== undefined ? { waitingReason: record.waitingReason } : {}),
      since: record.lastProgressAt,
    }
  }
}

/** Group a snapshot for the problems view. Every state is present, even empty. */
export function groupAgents(agents: readonly AgentProgressView[]): Record<AgentState, AgentProgressView[]> {
  const groups: Record<AgentState, AgentProgressView[]> = {
    working: [],
    waiting: [],
    stalled: [],
    loop: [],
    zombie: [],
  }
  for (const agent of agents) groups[agent.state].push(agent)
  return groups
}
