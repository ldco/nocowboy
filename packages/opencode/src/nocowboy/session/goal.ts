import { generateObject, type ModelMessage, type LanguageModel } from "ai"
import fs from "node:fs"
import path from "node:path"
import { z } from "zod"
import { Global } from "@nocowboy/core/global"
import * as Log from "@nocowboy/core/util/log"
import { ClientId } from "@/server/client-id"
import { createRunId } from "@/nocowboy/roadmap/metrics"
import { resetExhaustedTaskRecords } from "@/nocowboy/roadmap/worker-session"
import { capture as captureInstance } from "@/nocowboy/instance"
import type { AuditMode, AuditScope } from "@/nocowboy/roadmap/audit-scope"
import type { AuditLast } from "@/nocowboy/roadmap/audit-attempts"

const log = Log.create({ service: "session.goal" })

export type Goal = {
  condition: string
  react: number
  maxTurns: number
  createdAt: number
  /**
   * Autopilot: when true, the harness injects a synthetic continuation each
   * time the model stops without meeting the goal, so the session keeps
   * working with no human "continue". Off for a normal /goal.
   */
  auto: boolean
  /**
   * Roadmap runner: the goal's completion is decided deterministically from
   * docs/roadmap.json instead of the LLM judge. `blocked` is unresolved
   * critical work, not history: it keeps the goal open and must be unblocked.
   * The run is normally unbounded (`maxTurns === 0`) so it crosses every
   * roadmap stage instead of stopping at a fixed turn count.
   */
  roadmap?: boolean
  /**
   * Roadmap isolation: implement each item on its own branch in its own
   * worktree (.nocowboy/worktrees/<item>) instead of the human's working tree.
   * Absent means "on" for a roadmap goal (the default); `--no-isolate` stores
   * false.
   */
  isolate?: boolean
  /**
   * How many independent roadmap items a single run may work on at once. The
   * conductor dispatches one worker per item in the same message and still
   * merges one at a time; each worker gets its own worktree and branch. Absent
   * means DEFAULT_ROADMAP_PARALLEL; `/roadmap --parallel 1` is sequential.
   */
  parallel?: number
  /**
   * The project the run belongs to (the instance directory of the window that
   * armed it). A run may continue while a window of its project is open and
   * must stop when that project has no window left, even if other projects are
   * open. Absent for CLI/headless goals.
   */
  project?: string
  /** The UI window (process) that armed the run — logs and diagnostics. */
  client?: string
  /**
   * Durable id of this roadmap run. Per-item metrics are keyed by
   * (runId, item), so a restart resumes the same run instead of splitting it.
   */
  runId?: string
  /** Done-count when this run started; any increase requires an audit. */
  auditBase?: number
  /** Merges completed since the last passing roadmap-wide audit. */
  mergedSinceAudit?: number
  /**
   * A roadmap run starts with a pre-flight audit: stale in-review work and a
   * pre-existing regression are resolved before new items are dispatched.
   * Cleared by the first audit of the run (pass or fail).
   */
  preflight?: boolean
  /** The last roadmap-wide audit and the state it verified. */
  audit?: {
    done: number
    head: string
    ok: boolean
    at: number
    command?: string
    /**
     * The attempt never reached a verdict (cancelled, timed out, killed by a
     * signal). Not a code failure: it is retried at the same HEAD, but only
     * while it keeps making progress — see `interruptedStreak`.
     */
    interrupted?: boolean
    /** Why the attempt never reached a verdict (cancel signal, timeout, kill). */
    interruptedReason?: string
    /**
     * Consecutive interrupted attempts at the same (head, done, mode). Three of
     * them made no progress: the harness stops auto-retrying and escalates
     * instead of spinning for hours.
     */
    interruptedStreak?: number
    /**
     * The verdict covered only part of its scope (wave budget or feature limit).
     * Real progress is on disk and the next run resumes from the remainder, so
     * the audit is due again at the same state instead of being considered done.
     */
    partial?: boolean
    /**
     * Which audit produced this verdict. Absent on goals written before audit
     * scoping existed, which were all full completion audits. A `scoped`
     * verdict is a boundary early signal: it does not clear the merge debt.
     */
    mode?: AuditMode
    /** Deterministic scope of the verdict (see `computeAuditScope`). */
    scope?: AuditScope
  }
}

export const Verdict = z.object({
  ok: z.boolean(),
  impossible: z.boolean().optional(),
  reason: z.string(),
})
export type Verdict = z.infer<typeof Verdict>

export const DEFAULT_MAX_TURNS = 20

/**
 * Default batch width of a roadmap run: how many independent items the
 * conductor works on at once, one worker and one worktree per item.
 *
 * Eight is the measured optimum, not a preference: the deterministic width
 * benchmark (`bun run scripts/benchmark-width.ts`,
 * `docs/analysis/harness-width-8-benchmark.md`) pits one fixed 20-item set
 * against the real batch selector and metrics model at 4/6/8/10/12.
 * Width 8 cut wall time 39.3% versus 4 while keeping provider queue wait at
 * 6.2% of model-call time; 10/12 add at most 11.9% and push provider wait to
 * 25.3% (width 12), which is why the cap stays 8 instead of moving.
 * `/roadmap --parallel 1` opts back into the old sequential mode.
 */
export const DEFAULT_ROADMAP_PARALLEL = 8

/**
 * Hard cap on a roadmap batch, matching the worktree/worker capacity.
 *
 * The benchmark measures 10 and 12 explicitly: width 12 improves wall time by
 * 11.9% over 8 but queues 25.3% of model-call time for the provider (and a
 * batch above 8 has no worktree/worker capacity), so the cap stays 8.
 */
export const ROADMAP_PARALLEL_MAX = 8

/**
 * Clamp a stored or parsed parallelism value to a usable batch width. An absent
 * value means the default; a value below 1 or not finite means sequential.
 */
export function roadmapParallel(value?: number): number {
  const width = Math.floor(value ?? DEFAULT_ROADMAP_PARALLEL)
  if (!Number.isFinite(width) || width < 1) return 1
  return Math.min(width, ROADMAP_PARALLEL_MAX)
}

/**
 * Sentinel for "no turn budget": a roadmap autopilot run keeps going until the
 * roadmap is done (or the stall guard trips), not until an arbitrary turn
 * count. A large number rather than `0` so a goal file written by this build is
 * still read sanely by an older binary, whose `exhausted()` is `react >= maxTurns`
 * — it would treat `0` as "already exhausted" and kill the run on rollback.
 */
export const UNBOUNDED_MAX_TURNS = Number.MAX_SAFE_INTEGER

/**
 * True when the goal has no per-run turn budget. Only a roadmap goal can be
 * unbounded: a plain goal with `maxTurns <= 0` keeps the historical meaning
 * ("stop immediately"), so `goal_set(max_turns: 0)` cannot create an unbounded
 * judged loop outside the roadmap path.
 */
export function isUnbounded(goal: Pick<Goal, "maxTurns" | "roadmap">): boolean {
  return goal.roadmap === true && goal.maxTurns >= UNBOUNDED_MAX_TURNS
}

/** Human-readable budget: "∞" for an unbounded run, otherwise the number. */
export function formatMaxTurns(maxTurns: number): string {
  return maxTurns >= UNBOUNDED_MAX_TURNS ? "∞" : String(maxTurns)
}

/**
 * Whether a roadmap-wide audit is due before the next stage may start.
 *
 * The audit is the only thing that promotes merged work to done, so it is
 * due exactly when there is such work AND the run has nothing it can start right
 * now — the end of the roadmap, or a dependency boundary where every next item
 * needs a merged predecessor done. Without `ready.length === 0`, a
 * dependency-free roadmap would re-audit after every batch instead of exactly
 * once at the end of the run.
 */
export function auditPending(
  goal: Goal,
  summary: {
    inReview: readonly string[]
    merged: readonly string[]
    /** Merged rows whose latest audit failed: rework, not an audit to re-run. */
    rework?: readonly string[]
    ready: readonly string[]
    inProgress: readonly string[]
  },
): boolean {
  if (!goal.roadmap) return false
  // Pre-flight: merged work that predates this run is audited immediately,
  // before dispatching fresh items — that is what resolves a stale merge and a
  // pre-existing regression before the run keeps piling merges on top. Work
  // produced by this run's own merges waits until nothing is startable
  // (ready === 0): the end of the run.
  const preflight = goal.preflight === true
  // A merged row whose latest verdict FAILED is rework: re-running the same
  // audit at the same HEAD would replay the failure instead of fixing it. Only
  // rows awaiting a verdict keep the audit pending.
  const rework = new Set(summary.rework ?? [])
  const awaitingVerdict = summary.merged.filter((id) => !rework.has(id))
  return (
    awaitingVerdict.length > 0 &&
    // A ticket still with the reviewer is not in the trunk yet: completion-audit must
    // wait until every review has either merged or been sent back.
    summary.inReview.length === 0 &&
    summary.inProgress.length === 0 &&
    (preflight || summary.ready.length === 0)
  )
}

/**
 * Whether the harness should run completion-audit by itself right now. It skips while a
 * stage is in_progress (that item's verify would be omitted), and it does not
 * repeat a failed attempt at the same HEAD/done state — a fix must either
 * commit (new HEAD) or the conductor must re-run the tool manually.
 */
export function auditAttemptNeeded(input: {
  pending: boolean
  inProgress: string[]
  head: string
  /** Plain done count, matching what `setAudit` stores. Pairs with `head`. */
  done: number
  last?: AuditLast
  /**
   * The audit mode about to run. One verdict per HEAD per mode: a scoped PASS
   * is not a completion verdict, so the completion audit may still run at the
   * same HEAD; a repeat of the same mode at the same HEAD is a replay.
   */
  mode?: AuditMode
}): boolean {
  if (!input.pending) return false
  if (input.inProgress.length > 0) return false
  // One verdict per (HEAD, done, mode). A verdict that never reached a verdict
  // (cancel/timeout/SIGKILL) proved nothing, so the harness must retry it
  // instead of handing the audit to the conductor as a permanent "pending"
  // step. `done` is included because a promotion changes the state the verdict
  // covers even when the HEAD is unchanged.
  if (input.last) {
    const lastMode: AuditMode = input.last.mode ?? "full"
    const sameState =
      input.last.head === input.head &&
      input.last.done === input.done &&
      (input.mode === undefined || lastMode === input.mode)
    if (input.last.interrupted) {
      // A bounded retry, not an infinite one: three interrupted attempts at the
      // same (head, done, mode) made no progress. Re-running unchanged is a
      // spin (2 h 03 min / 17 runs on PM4), so stop and let the harness
      // escalate. A new HEAD or done count re-arms the audit.
      if (sameState && (input.last.interruptedStreak ?? 1) >= 3) return false
    } else if (sameState && input.last.partial !== true) {
      // A partial wave stopped on its budget with work still on disk: the next
      // turn resumes from the remaining merged rows.
      return false
    }
  }
  return true
}

/**
 * The consecutive-interruption counter stored with the next verdict.
 *
 * Only an interruption counts: a real verdict resets it. The counter grows only
 * while the audit is stuck at the same state, which is exactly the spin this
 * guard exists to stop.
 */
export function nextInterruptedStreak(input: {
  last?: AuditLast
  head: string
  done: number
  mode: AuditMode
  interrupted: boolean
}): number {
  if (!input.interrupted) return 0
  const last = input.last
  const sameState =
    last?.interrupted === true &&
    last.head === input.head &&
    last.done === input.done &&
    (last.mode ?? "full") === input.mode
  if (!sameState) return 1
  return (last?.interruptedStreak ?? 1) + 1
}

/**
 * True when the goal was created before this process started, i.e. it was
 * restored from disk after a restart. The loop then continues on the next turn,
 * and the user should be told why their session is still working.
 *
 * Auto-continuing without a user message is deliberately NOT done: it would
 * spend tokens on launch with nobody watching.
 */
export function isRestoredFromPreviousRun(goal: Goal, processStartedAt: number): boolean {
  return goal.createdAt < processStartedAt
}

/** One-line notice shown in a session whose goal survived a restart. */
export function restoredGoalNotice(goal: Goal): string {
  return `Goal restored after a restart: "${goal.condition}" — turn ${goal.react}/${formatMaxTurns(goal.maxTurns)}. The loop continues on your next message; clear it with /goal clear.`
}

const JUDGE_SYSTEM = `You are evaluating a stop-condition hook. Read the conversation transcript carefully, then judge whether the user-provided condition is satisfied.

Your response must be a JSON object with one of these shapes:
- {"ok": true, "reason": "<quote evidence from the transcript that satisfies the condition>"}
- {"ok": false, "reason": "<quote what is missing or what blocks the condition>"}
- {"ok": false, "impossible": true, "reason": "<explain why the condition can never be satisfied>"}

Always include a "reason" field, quoting specific text from the transcript whenever possible.`

const judgeUser = (condition: string, evidence?: string) =>
  [
    "Based on the conversation transcript above, has the following stopping condition been satisfied?",
    "Answer based on transcript evidence only.",
    "",
    `Condition: ${condition}`,
    ...(evidence ? ["", `Measured evidence: ${evidence}`, "A claim of verification that did not change the repository is not progress."] : []),
  ].join("\n")

// Per-session goal state, persisted so an autonomous run survives a restart.
//
// One file per session (never a shared one): several NoCowboy instances run at
// once, and a shared file would let one instance clobber another's goal.
// Override the directory in tests with NOCOWBOY_GOALS_DIR.
function goalsDir(): string {
  return process.env.NOCOWBOY_GOALS_DIR ?? path.join(Global.Path.data, "goals")
}

function goalFile(sessionID: string): string {
  return path.join(goalsDir(), `${sessionID.replace(/[^A-Za-z0-9._-]/g, "_")}.json`)
}

function read(sessionID: string): Goal | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(goalFile(sessionID), "utf-8")) as Partial<Goal>
    if (typeof parsed.condition !== "string" || typeof parsed.maxTurns !== "number") return undefined
    return {
      condition: parsed.condition,
      react: typeof parsed.react === "number" ? parsed.react : 0,
      maxTurns: parsed.maxTurns,
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      auto: parsed.auto === true,
      roadmap: parsed.roadmap === true,
      ...(typeof parsed.project === "string" && parsed.project.length > 0 ? { project: parsed.project } : {}),
      ...(typeof parsed.client === "string" && parsed.client.length > 0 ? { client: parsed.client } : {}),
      ...(typeof parsed.isolate === "boolean" ? { isolate: parsed.isolate } : {}),
      ...(typeof parsed.parallel === "number" && parsed.parallel > 0 ? { parallel: parsed.parallel } : {}),
      ...(typeof parsed.auditBase === "number" ? { auditBase: parsed.auditBase } : {}),
      ...(typeof parsed.mergedSinceAudit === "number" && parsed.mergedSinceAudit > 0
        ? { mergedSinceAudit: parsed.mergedSinceAudit }
        : {}),
      ...(parsed.preflight === true ? { preflight: true } : {}),
      ...(parsed.audit &&
      typeof parsed.audit === "object" &&
      typeof parsed.audit.done === "number" &&
      typeof parsed.audit.head === "string" &&
      typeof parsed.audit.ok === "boolean"
        ? {
            audit: {
              done: parsed.audit.done,
              head: parsed.audit.head,
              ok: parsed.audit.ok,
              at: typeof parsed.audit.at === "number" ? parsed.audit.at : Date.now(),
              ...(typeof parsed.audit.command === "string" ? { command: parsed.audit.command } : {}),
              ...(parsed.audit.interrupted === true ? { interrupted: true } : {}),
              ...(typeof parsed.audit.interruptedReason === "string"
                ? { interruptedReason: parsed.audit.interruptedReason }
                : {}),
              ...(typeof parsed.audit.interruptedStreak === "number" && parsed.audit.interruptedStreak >= 0
                ? { interruptedStreak: parsed.audit.interruptedStreak }
                : {}),
              ...(parsed.audit.partial === true ? { partial: true } : {}),
              ...(parsed.audit.mode === "full" || parsed.audit.mode === "scoped" || parsed.audit.mode === "completion"
                ? { mode: parsed.audit.mode }
                : {}),
              ...(parsed.audit.scope && typeof parsed.audit.scope === "object"
                ? { scope: parsed.audit.scope as AuditScope }
                : {}),
            },
          }
        : {}),
    }
  } catch {
    // No goal for this session, or an unreadable file — either way, no goal.
    return undefined
  }
}

function write(sessionID: string, goal: Goal): void {
  try {
    fs.mkdirSync(goalsDir(), { recursive: true })
    fs.writeFileSync(goalFile(sessionID), JSON.stringify(goal, null, 2), "utf-8")
  } catch (error) {
    // Durability is best-effort: a failed write must not break the turn, but it
    // must be visible — a silently lost goal would look like a bug later.
    log.warn("failed to persist goal", { sessionID, error })
  }
}

function remove(sessionID: string): void {
  try {
    fs.rmSync(goalFile(sessionID), { force: true })
  } catch (error) {
    log.warn("failed to remove goal", { sessionID, error })
  }
}

/**
 * Audit state of the most recent roadmap run of the same project.
 *
 * A resume writes a fresh goal, and a goal without `audit`/`mergedSinceAudit`
 * is indistinguishable from "never audited": the harness re-runs the whole
 * completion sweep. Carrying the last verdict forward keeps the merge debt and
 * the no-progress guard meaningful across a session boundary. Returns nothing
 * when the project has no earlier run — a first run must audit normally.
 */
function inheritedAudit(
  sessionID: string,
  project: string | undefined,
): Pick<Goal, "audit" | "mergedSinceAudit"> {
  if (!project) return {}
  let files: string[]
  try {
    files = fs.readdirSync(goalsDir())
  } catch {
    return {}
  }
  const self = sessionID.replace(/[^A-Za-z0-9._-]/g, "_")
  // Two candidates, one rule: a verdict outranks recency. The newest goal of a
  // project is often the one a resume just armed — it has no audit yet, and
  // preferring it discarded the interrupted verdict of the run before it (the
  // PM4 ten invisible attempts). Among goals that did audit, the freshest
  // verdict wins; recency is only the fallback when nobody audited.
  let audited: Goal | undefined
  let newest: Goal | undefined
  for (const file of files) {
    if (!file.endsWith(".json")) continue
    const id = file.slice(0, -".json".length)
    if (id === self) continue
    const candidate = read(id)
    if (!candidate?.roadmap || candidate.project !== project) continue
    if (!newest || candidate.createdAt > newest.createdAt) newest = candidate
    if (!candidate.audit) continue
    if (!audited || candidate.audit.at > (audited.audit?.at ?? 0)) audited = candidate
  }
  const best = audited ?? newest
  if (!best) return {}
  return {
    ...(best.audit ? { audit: best.audit } : {}),
    ...(best.mergedSinceAudit && best.mergedSinceAudit > 0
      ? { mergedSinceAudit: best.mergedSinceAudit }
      : {}),
  }
}

export namespace GoalService {
  export function set(
    sessionID: string,
    condition: string,
    maxTurns: number = DEFAULT_MAX_TURNS,
    auto = false,
    roadmap = false,
    isolate?: boolean,
    parallel?: number,
    /** Owning window; defaults to the client of the current request. */
    owner?: string,
    /** Owning project; defaults to the instance directory of the current request. */
    projectDir?: string,
  ): void {
    // The goal belongs to the project whose window armed it (the client id is
    // diagnostics). Captured here, not passed by every caller, so a tool call
    // or a command handler cannot forget it.
    const client = owner ?? ClientId.capture()
    const project = projectDir ?? captureInstance()?.directory
    const inherited = roadmap ? inheritedAudit(sessionID, project) : {}
    // Arming a roadmap run is a human decision: a budget exhausted by an
    // earlier run (or by restarts, before a parent abort stopped counting as a
    // failure) must not refuse to dispatch the item again. The interruption
    // stays recorded; only the counter is granted a fresh start.
    if (roadmap && project) {
      const reset = resetExhaustedTaskRecords(project)
      if (reset.length > 0) log.info("task attempt budgets reset for a new roadmap run", { items: reset })
    }
    write(sessionID, {
      condition,
      react: 0,
      maxTurns,
      createdAt: Date.now(),
      auto,
      roadmap,
      ...(roadmap ? { preflight: true, runId: createRunId() } : {}),
      ...inherited,
      ...(project ? { project } : {}),
      ...(client ? { client } : {}),
      ...(isolate !== undefined ? { isolate } : {}),
      ...(parallel !== undefined ? { parallel } : {}),
    })
  }

  /**
   * Change the isolation/parallelism knobs of a live roadmap run without
   * resetting its target, budget or turn count. Used by `/roadmap --no-isolate`
   * and `--parallel N` when the run is already active.
   */
  export function setRoadmapOptions(
    sessionID: string,
    options: { isolate?: boolean; parallel?: number },
  ): Goal | undefined {
    const goal = read(sessionID)
    if (!goal) return undefined
    if (options.isolate !== undefined) goal.isolate = options.isolate
    if (options.parallel !== undefined) goal.parallel = options.parallel
    write(sessionID, goal)
    return goal
  }
  /**
   * Record the done-count at the start of a run. Only the first call writes, so
   * a restored run keeps its original baseline.
   */
  export function ensureAuditBase(sessionID: string, done: number): void {
    const goal = read(sessionID)
    if (!goal?.roadmap || typeof goal.auditBase === "number") return
    goal.auditBase = done
    write(sessionID, goal)
  }

  /** Record that a stage was merged; the next roadmap-wide audit is due. */
  export function markMerged(sessionID: string): void {
    const goal = read(sessionID)
    if (!goal?.roadmap) return
    goal.mergedSinceAudit = (goal.mergedSinceAudit ?? 0) + 1
    write(sessionID, goal)
  }

  /**
   * Store an audit verdict. A passing completion audit (`full` or the scoped
   * `completion` mode, which promotes the merged work in flight) clears the
   * merge debt. A `scoped` boundary PASS is an early signal and explicitly does
   * not mean the merged work has been promoted.
   */
  export function setAudit(
    sessionID: string,
    audit: {
      done: number
      head: string
      ok: boolean
      command?: string
      interrupted?: boolean
      interruptedReason?: string
      interruptedStreak?: number
      /** The wave stopped before draining its scope; merge debt is not settled. */
      partial?: boolean
      mode?: AuditMode
      scope?: AuditScope
    },
  ): void {
    const goal = read(sessionID)
    if (!goal?.roadmap) return
    goal.audit = { ...audit, at: Date.now() }
    // A partial wave made real, durable progress but did not drain the merge
    // debt: keep it so the next run still audits the remainder.
    if (audit.ok && (audit.mode ?? "full") !== "scoped" && !audit.partial) goal.mergedSinceAudit = 0
    goal.preflight = false
    write(sessionID, goal)
  }

  export function get(sessionID: string): Goal | undefined {
    return read(sessionID)
  }

  /**
   * Flip the autopilot mode of an existing goal without touching its target:
   * the condition, budget and turn count are preserved, so pausing and
   * re-arming a run never restarts it. Returns the updated goal, or undefined
   * when there is no goal to arm (the caller reports the guidance).
   */
  /**
   * Mark an existing goal as live in THIS process: `createdAt` moves to now and
   * ownership follows the window that armed it. Budget, condition and turn
   * counter stay untouched — resume must not reset progress.
   *
   * Without this, a goal restored from a previous server process stays older
   * than `PROCESS_STARTED_AT` even after `/autopilot resume` starts it here,
   * and the live-run rule (`isRestoredFromPreviousRun`) keeps treating a
   * running conductor as a ghost — which lets a second `/roadmap` arm a
   * parallel conductor over it.
   */
  export function touch(sessionID: string): Goal | undefined {
    const goal = read(sessionID)
    if (!goal) return undefined
    const client = ClientId.capture()
    const project = captureInstance()?.directory
    write(sessionID, {
      ...goal,
      createdAt: Date.now(),
      ...(client ? { client } : {}),
      ...(project ? { project } : {}),
    })
    return read(sessionID)
  }

  export function setAuto(sessionID: string, auto: boolean): Goal | undefined {
    const goal = read(sessionID)
    if (!goal) return undefined
    goal.auto = auto
    write(sessionID, goal)
    return goal
  }

  /**
   * Move a live run to another session, e.g. a new task started while the run
   * is still going.
   *
   * The target, budget and turn counter are carried over unchanged, so the
   * adopted run is neither re-armed from zero nor treated as a fresh first
   * turn — both of those re-inject the whole conductor template. `createdAt` is
   * refreshed because the goal now belongs to this process's new session (it is
   * a continuation, not a goal restored from an earlier process). The source
   * goal is removed so exactly one conductor drives the run.
   */
  export function transfer(fromSessionID: string, toSessionID: string): Goal | undefined {
    if (fromSessionID === toSessionID) return read(fromSessionID)
    const goal = read(fromSessionID)
    if (!goal) return undefined
    // The adopting project now owns the run: when that project has no window
    // left, the work it took over stops — not the project that first armed it.
    const client = ClientId.capture()
    const project = captureInstance()?.directory
    write(toSessionID, {
      ...goal,
      createdAt: Date.now(),
      ...(project ? { project } : {}),
      ...(client ? { client } : {}),
    })
    remove(fromSessionID)
    return read(toSessionID)
  }

  /**
   * All persisted goals (best-effort). Used to seed a client's view of live
   * goal state when it connects, so a badge is correct immediately instead of
   * waiting for the next goal mutation.
   */
  export function list(): { sessionID: string; goal: Goal }[] {
    try {
      return fs
        .readdirSync(goalsDir())
        .filter((file) => file.endsWith(".json"))
        .flatMap((file) => {
          const sessionID = file.slice(0, -".json".length)
          const goal = read(sessionID)
          return goal ? [{ sessionID, goal }] : []
        })
    } catch {
      return []
    }
  }

  export function clear(sessionID: string): void {
    remove(sessionID)
  }

  /** Increment the turn counter and return the new value (1-based after first call). */
  export function bumpReact(sessionID: string): number {
    const goal = read(sessionID)
    if (!goal) return 0
    goal.react += 1
    write(sessionID, goal)
    return goal.react
  }

  /** True once the turn budget is exhausted — guards against infinite loops. */
  export function exhausted(sessionID: string): boolean {
    const goal = read(sessionID)
    if (!goal) return false
    if (isUnbounded(goal)) return false
    return goal.react >= goal.maxTurns
  }

  /**
   * Run the judge model over the conversation against the active goal's
   * condition. Returns the verdict or null if evaluation fails.
   * Caller must provide the resolved AI SDK model instance.
   */
  export async function evaluate(input: {
    condition: string
    messages: ModelMessage[]
    model: LanguageModel
    /**
     * Measured repository state (see goal-liveness `evidenceText`). Without it
     * the judge only sees prose, so "I ran the tests again" reads as progress
     * and a completed goal is never judged met — the 2026-11-10 loop.
     */
    evidence?: string
  }): Promise<Verdict | null> {
    try {
      const result = await generateObject({
        temperature: 0,
        messages: [
          { role: "system", content: JUDGE_SYSTEM } satisfies ModelMessage,
          ...input.messages,
          { role: "user", content: judgeUser(input.condition, input.evidence) } satisfies ModelMessage,
        ],
        model: input.model,
        schema: Verdict,
      })
      return Verdict.parse(result.object)
    } catch {
      return null
    }
  }
}
