// Long-running command runner for task worktrees.
//
// `finish` used to run every git command through `Bun.spawnSync`: the whole
// event loop blocked, nothing was streamed to the UI, and a hung git hook could
// freeze the tool forever with no way to cancel. This runner keeps the work
// asynchronous, streams output, enforces a per-command timeout and a
// no-output watchdog, and kills the whole process group on cancellation.
//
// Interactive prompts are disabled in the environment: a worktree merge must
// never wait for an editor, a credential prompt, or a pager.

import { appendFileSync, mkdirSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import * as Log from "@nocowboy/core/util/log"
import { isHeavyCommand, sharedHeavyGovernor, type HeavyGovernor } from "@/nocowboy/governor/heavy"
import { acquireEnvironmentLease, isE2ECommand } from "@/nocowboy/governor/environment"
import { governorLimits } from "@/nocowboy/governor/runtime"
import { GovernorAbortError } from "@/nocowboy/governor/semaphore"
import type { GovernorLimits } from "@/nocowboy/governor/limits"
import { registerChild, unregisterChild } from "@/nocowboy/child-registry"

const log = Log.create({ service: "worktree-runner" }) // nocowboy_change - child pid/exit trace

/** How long a single command may run before it is considered hung. */
export const DEFAULT_TIMEOUT_MS = 120_000
/** Cleanup (`worktree remove`, `branch -d`) is allowed less time. */
export const DEFAULT_CLEANUP_TIMEOUT_MS = 60_000
/** Verification commands (`bun test`, roadmap verifier) are legitimately slow. */
export const DEFAULT_VERIFY_TIMEOUT_MS = 10 * 60_000
/** No output for this long means the process looks frozen to a human. */
export const DEFAULT_STALL_MS = 60_000

/** Progress events carry both a stable code and a Russian human line. */
export type WorktreeEventCode =
  | "worktree.step"
  | "worktree.output"
  | "worktree.done"
  | "worktree.error"
  | "worktree.stall"
  | "worktree.timeout"
  | "worktree.cancelled"
  | "worktree.recovery"
  | "worktree.retry"
  | "worktree.wait"

export type WorktreeEventPhase = "start" | "output" | "done" | "error" | "stall" | "timeout" | "cancelled" | "wait"

export interface WorktreeProgress {
  phase: WorktreeEventPhase
  code: WorktreeEventCode
  /** Human-readable Russian line, already formatted for the UI/log. */
  line: string
  /** Step key used by the TUI for localized labels. */
  step?: string
  command?: string
  output?: string
  elapsedMs?: number
  idleMs?: number
  timeoutMs?: number
}

export interface WorktreeTimeouts {
  timeoutMs: number
  cleanupTimeoutMs: number
  verifyTimeoutMs: number
  stallMs: number
}

export interface WorktreeRunOptions {
  signal?: AbortSignal
  /**
   * The project's trunk metadata contract (ADR-018): extra paths a stage may
   * change and the command that regenerates them. Absent = built-in roadmap
   * paths plus harness runtime state only.
   */
  roadmap?: import("./metadata").RoadmapMetadataConfig
  /**
   * Durable per-item phase metrics for the active roadmap run. Optional and
   * failure-isolated: telemetry must never fail a worktree operation.
   */
  metrics?: import("./metrics").MetricsSink
  /** Test seam: a private heavy-command governor instead of the shared one. */
  governor?: HeavyGovernor
  /** Test seam: resolved governor limits (e2e port range and friends). */
  governorLimits?: GovernorLimits
  onProgress?: (event: WorktreeProgress) => void
  timeoutMs?: number
  cleanupTimeoutMs?: number
  verifyTimeoutMs?: number
  stallMs?: number
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : fallback
}

export function resolveTimeouts(options: WorktreeRunOptions = {}): WorktreeTimeouts {
  return {
    timeoutMs: options.timeoutMs ?? envNumber("NOCOWBOY_WORKTREE_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
    cleanupTimeoutMs:
      options.cleanupTimeoutMs ?? envNumber("NOCOWBOY_WORKTREE_CLEANUP_TIMEOUT_MS", DEFAULT_CLEANUP_TIMEOUT_MS),
    verifyTimeoutMs:
      options.verifyTimeoutMs ?? envNumber("NOCOWBOY_WORKTREE_VERIFY_TIMEOUT_MS", DEFAULT_VERIFY_TIMEOUT_MS),
    stallMs: options.stallMs ?? envNumber("NOCOWBOY_WORKTREE_STALL_MS", DEFAULT_STALL_MS),
  }
}

/** Append-only, user-accessible log under the global data directory. */
export interface WorktreeLog {
  path: string
  write(line: string): void
}

export function createWorktreeLog(root: string, id: string): WorktreeLog {
  // Outside the repository on purpose: a log file inside it would show up in
  // `git status` and make `finish` refuse its own trunk as dirty.
  const hash = Bun.hash(root).toString(16)
  const directory = path.join(Global.Path.data, "logs")
  const file = path.join(directory, `worktree-${id}-${hash}.log`)
  try {
    mkdirSync(directory, { recursive: true })
  } catch {
    // A read-only repository must not make the merge fail: logging is
    // diagnostic, not part of the transaction.
  }
  const MAX_LOG_BYTES = 5 * 1024 * 1024
  let written = 0
  let truncated = false
  return {
    path: file,
    write(line: string) {
      if (written >= MAX_LOG_BYTES) {
        if (truncated) return
        truncated = true
        try {
          appendFileSync(file, "\n[log truncated: 5 MiB limit]\n")
        } catch {
          // Diagnostic only.
        }
        return
      }
      const text = `${line.replace(/\r?\n$/, "")}\n`
      written += Buffer.byteLength(text, "utf-8")
      try {
        appendFileSync(file, text)
      } catch {
        // Same reason: never fail an operation because its log is unwritable.
      }
    },
  }
}

export type CommandKind = "ok" | "exit" | "timeout" | "cancelled" | "spawn-error"

export interface CommandResult {
  ok: boolean
  kind: CommandKind
  code: number | null
  stdout: string
  stderr: string
  error?: string
  timedOut: boolean
  cancelled: boolean
  elapsedMs: number
}

export interface RunCommandInput {
  cwd: string
  argv: string[]
  /** Step key (stable, used by the TUI catalog). */
  stepKey: string
  /** Human-readable Russian step label. */
  step: string
  timeoutMs: number
  stallMs: number
  signal?: AbortSignal
  onProgress?: (event: WorktreeProgress) => void
  log?: WorktreeLog
  /** Probe commands: logged, but they do not produce a visible step line. */
  quiet?: boolean
  /** Roadmap item the command belongs to (wait metrics + e2e lease key). */
  item?: string
  /** Durable wait recording; optional and failure-isolated. */
  metrics?: import("./metrics").MetricsSink
  /** Test seam for the heavy-command semaphore. */
  governor?: HeavyGovernor
  /** Test seam for the e2e port range. */
  governorLimits?: GovernorLimits
  /** Force/disable heavy classification when argv is not self-describing. */
  heavy?: boolean
  /** Extra environment (the e2e lease) merged over the process environment. */
  env?: Record<string, string | undefined>
  /** Repository root that owns e2e leases (defaults to `cwd`). */
  environmentRoot?: string
}

const TAIL_LIMIT = 8_000
const STREAM_THROTTLE_MS = 150

function seconds(ms: number): number {
  return Math.max(1, Math.round(ms / 1000))
}

function commandText(argv: string[]): string {
  return argv
    .map((part) => (/[\s"]/.test(part) ? JSON.stringify(part) : part))
    .join(" ")
}

function gitEnv(extra?: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    ...process.env,
    ...extra,
    // Never wait for a human: an editor, a credential prompt or a pager turns
    // a merge into a silent freeze.
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    GIT_SEQUENCE_EDITOR: "true",
    GIT_PAGER: "cat",
    GIT_MERGE_AUTOEDIT: "no",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS_REQUIRE: "never",
  }
}

function killTree(pid: number, signal: NodeJS.Signals): void {
  // Spawned with `detached`, so the child leads its own process group; killing
  // the group takes hooks (bash → bun → tests) down with it.
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal)
      return
    } catch {
      // Fall through to the direct pid.
    }
  }
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone.
  }
}

function waitEvent(input: RunCommandInput, code: "worktree.wait", line: string, extra: Partial<WorktreeProgress> = {}): void {
  if (input.quiet) return
  try {
    input.onProgress?.({
      phase: "wait",
      code,
      step: input.step,
      line,
      ...extra,
    })
  } catch {
    // A UI callback must never break a slot acquisition.
  }
}

/**
 * Gate a heavy command behind the shared semaphore, record the wait, and run
 * the command with an isolated e2e environment when it needs one. Non-heavy
 * commands go straight through: gating `git status` would only add latency.
 */
function withIsolatedEnvironment(input: RunCommandInput, command: string): RunCommandInput {
  if (!input.item || !isE2ECommand(command)) return input
  const environment = acquireEnvironmentLease({
    root: input.environmentRoot ?? input.cwd,
    item: input.item,
    limits: input.governorLimits ?? governorLimits(),
  })
  return { ...input, env: { ...input.env, ...environment.env } }
}

export async function runCommand(input: RunCommandInput): Promise<CommandResult> {
  const command = commandText(input.argv)
  const heavy = input.heavy ?? isHeavyCommand(input.argv)
  if (!heavy) return runCommandUngated(withIsolatedEnvironment(input, command))

  const governor = input.governor ?? sharedHeavyGovernor()
  let permit: { waitMs: number; release(): void }
  try {
    permit = await governor.acquire({
      command,
      ...(input.item ? { item: input.item } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      onQueued: () => waitEvent(input, "worktree.wait", `⏳ Ожидание слота тяжёлой команды: ${input.step}`, { command }),
    })
  } catch (error) {
    if (error instanceof GovernorAbortError) {
      const text = `Операция отменена до получения слота: ${input.step}`
      input.log?.write(`[cancelled] ${text}`)
      waitEvent(input, "worktree.wait", `✗ ${text}`, { command })
      return { ok: false, kind: "cancelled", code: null, stdout: "", stderr: "", error: text, timedOut: false, cancelled: true, elapsedMs: 0 }
    }
    throw error
  }

  try {
    if (permit.waitMs > 0) {
      input.log?.write(`[wait] ${command} waited ${permit.waitMs}ms for a heavy slot`)
      if (input.item) {
        input.metrics?.recordWait({ item: input.item, kind: "heavy", label: command, ms: permit.waitMs })
      }
      waitEvent(input, "worktree.wait", `⏳ Слот получен после ожидания ${seconds(permit.waitMs)}с: ${input.step}`, {
        command,
        elapsedMs: permit.waitMs,
      })
    }
    return await runCommandUngated(withIsolatedEnvironment(input, command))
  } finally {
    permit.release()
  }
}

/**
 * Run one command with streaming, a hard timeout, a stall watchdog and
 * cancellation. Cancellation and timeout kill the whole process group.
 */
async function runCommandUngated(input: RunCommandInput): Promise<CommandResult> {
  const started = Date.now()
  const emit = (event: WorktreeProgress) => {
    if (input.quiet && event.phase !== "stall" && event.phase !== "timeout" && event.phase !== "cancelled") return
    try {
      input.onProgress?.(event)
    } catch {
      // A UI callback must never break the merge.
    }
  }

  const command = commandText(input.argv)
  input.log?.write(`\n[${new Date().toISOString()}] $ ${command}  (cwd=${input.cwd}, timeout=${seconds(input.timeoutMs)}s)`)
  emit({
    phase: "start",
    code: "worktree.step",
    step: input.step,
    line: `→ ${input.step}`,
    command,
  })

  if (input.signal?.aborted) {
    const error = `Операция отменена пользователем до запуска: ${input.step}`
    input.log?.write(`[cancelled] ${error}`)
    emit({ phase: "cancelled", code: "worktree.cancelled", step: input.step, line: `✗ ${error}` })
    return { ok: false, kind: "cancelled", code: null, stdout: "", stderr: "", error, timedOut: false, cancelled: true, elapsedMs: 0 }
  }

  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(input.argv, {
      cwd: input.cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: gitEnv(input.env),
      detached: process.platform !== "win32",
    } as Parameters<typeof Bun.spawn>[1])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const text = `Не удалось запустить команду: ${message}`
    input.log?.write(`[spawn-error] ${text}`)
    emit({ phase: "error", code: "worktree.error", step: input.step, line: `✗ ${text}`, command })
    return {
      ok: false,
      kind: "spawn-error",
      code: null,
      stdout: "",
      stderr: "",
      error: `${text}\n${command}`,
      timedOut: false,
      cancelled: false,
      elapsedMs: Date.now() - started,
    }
  }

  // Detached group: record its owner so a crashed/frozen harness can be reaped
  // at the next boot instead of leaving a runner group behind.
  registerChild({ pgid: proc.pid, command, root: input.cwd, kind: "worktree" })
  log.info("worktree command start", {
    pid: proc.pid,
    step: input.step,
    command,
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
  })

  let stdout = ""
  let stderr = ""
  let tail = ""
  let lastOutput = Date.now()
  let lastEmit = 0
  // Text accumulated since the last emitted chunk. Throttling must not drop
  // output: the UI appends only what it receives, so a suppressed chunk would
  // silently disappear from the live view.
  let pending = ""
  let settled = false
  let timedOut = false
  let cancelled = false

  const timers: ReturnType<typeof setTimeout>[] = []
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined
  let stallTimer: ReturnType<typeof setInterval> | undefined
  // A killed process can leave a grandchild holding the pipes after an escaped
  // process group. Cancellation must still return promptly, so it settles the
  // wait after a short grace period instead of the command's full timeout.
  let forceSettle: (() => void) | undefined
  const forced = new Promise<void>((resolve) => {
    forceSettle = resolve
  })

  const killSoon = () => {
    killTree(proc.pid, "SIGTERM")
    timers.push(
      setTimeout(() => {
        if (settled) return
        killTree(proc.pid, "SIGKILL")
        forceSettle?.()
      }, 5_000),
    )
  }

  const flushPending = () => {
    if (!pending) return
    const delta = pending
    pending = ""
    emit({
      phase: "output",
      code: "worktree.output",
      step: input.step,
      line: delta,
      output: tail,
      elapsedMs: Date.now() - started,
    })
  }

  const onAbort = () => {
    if (settled) return
    flushPending()
    cancelled = true
    const line = `✗ Операция отменена пользователем: ${input.step}`
    input.log?.write(`[cancelled] ${line}`)
    emit({ phase: "cancelled", code: "worktree.cancelled", step: input.step, line, command })
    // git may be mid-rebase or mid-merge: the caller needs to roll it back.
    killSoon()
  }

  const onTimeout = () => {
    if (settled) return
    flushPending()
    timedOut = true
    const line = `⚠ Операция превысила время ожидания (${seconds(input.timeoutMs)}с): ${input.step}. Возможно зависание.`
    input.log?.write(`[timeout] ${line}`)
    emit({
      phase: "timeout",
      code: "worktree.timeout",
      step: input.step,
      line,
      command,
      elapsedMs: Date.now() - started,
      timeoutMs: input.timeoutMs,
    })
    killSoon()
  }

  const read = async (stream: ReadableStream<Uint8Array> | undefined, name: "stdout" | "stderr") => {
    if (!stream) return
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        if (!chunk) continue
        if (name === "stdout") stdout += chunk
        else stderr += chunk
        tail += chunk
        if (tail.length > TAIL_LIMIT) tail = tail.slice(-TAIL_LIMIT)
        lastOutput = Date.now()
        input.log?.write(`[${name}] ${chunk}`)
        pending += chunk
        const now = Date.now()
        if (now - lastEmit >= STREAM_THROTTLE_MS) {
          lastEmit = now
          flushPending()
        }
      }
    } catch {
      // A killed process closes its pipes abruptly; that is expected.
    }
  }

  const reads = Promise.all([
    read(proc.stdout as ReadableStream<Uint8Array> | undefined, "stdout"),
    read(proc.stderr as ReadableStream<Uint8Array> | undefined, "stderr"),
  ])
  timeoutTimer = setTimeout(onTimeout, input.timeoutMs)
  const checkEvery = Math.min(10_000, Math.max(1_000, input.stallMs))
  stallTimer = setInterval(() => {
    if (settled) return
    const idle = Date.now() - lastOutput
    if (idle < input.stallMs) return
    // Silence is not a hang: a build or a test runner can buffer its output.
    // Say what is true — the command is alive but quiet — so nobody cancels a
    // multi-minute verify by reflex.
    const line = `⚠ Нет вывода ${seconds(idle)}с — команда ещё выполняется. Esc прервёт операцию.`
    input.log?.write(`[stall] ${line}`)
    emit({
      phase: "stall",
      code: "worktree.stall",
      step: input.step,
      line,
      idleMs: idle,
      elapsedMs: Date.now() - started,
      timeoutMs: input.timeoutMs,
    })
  }, checkEvery)

  if (input.signal) {
    if (input.signal.aborted) onAbort()
    else input.signal.addEventListener("abort", onAbort, { once: true })
  }

  // The timeout path always kills, so the exit promise resolves; the extra
  // race only protects against a grandchild that escaped the process group and
  // kept the pipe open.
  await Promise.race([Promise.all([proc.exited, reads]), forced])
  settled = true
  unregisterChild(proc.pid)
  for (const timer of timers) clearTimeout(timer)
  if (timeoutTimer) clearTimeout(timeoutTimer)
  if (stallTimer) clearInterval(stallTimer)
  input.signal?.removeEventListener("abort", onAbort)

  flushPending()
  const elapsedMs = Date.now() - started
  const code = proc.exitCode ?? null
  const flushed = (tail + (tail.endsWith("\n") ? "" : "\n")).trimEnd()
  input.log?.write(
    `[exit] code=${code} elapsed=${elapsedMs}ms${timedOut ? " TIMEOUT" : ""}${cancelled ? " CANCELLED" : ""}`,
  )
  log.info("worktree command end", {
    pid: proc.pid,
    step: input.step,
    command,
    code,
    elapsedMs,
    timedOut,
    cancelled,
  })

  if (cancelled) {
    const error = `Операция отменена пользователем: ${input.step}`
    return { ok: false, kind: "cancelled", code, stdout, stderr, error, timedOut: false, cancelled: true, elapsedMs }
  }
  if (timedOut) {
    const error = `Операция превысила время ожидания (${seconds(input.timeoutMs)}с): ${input.step}. Возможно зависание.${flushed ? `\nПоследний вывод:\n${flushed}` : ""}`
    return { ok: false, kind: "timeout", code, stdout, stderr, error, timedOut: true, cancelled: false, elapsedMs }
  }
  if (code !== 0) {
    const error = stderr.trim() || stdout.trim() || `Команда завершилась с кодом ${code}`
    emit({
      phase: "error",
      code: "worktree.error",
      step: input.step,
      line: `✗ ${input.step}: код ${code}`,
      command,
      output: tail,
    })
    return { ok: false, kind: "exit", code, stdout, stderr, error, timedOut: false, cancelled: false, elapsedMs }
  }

  emit({
    phase: "done",
    code: "worktree.done",
    step: input.step,
    line: `✓ ${input.step} (${elapsedMs} мс)`,
    command,
    elapsedMs,
  })
  return { ok: true, kind: "ok", code, stdout, stderr, timedOut: false, cancelled: false, elapsedMs }
}
