/**
 * Shared live renderer state for the `worktree` tool.
 *
 * Two session views render tool calls (the main route and the v2 event-system
 * route). Both must show the same streaming output, elapsed timer, stall banner
 * and conflict detail — otherwise the same merge looks alive in one view and
 * frozen in the other. This hook owns that state; each view only supplies its
 * own Spinner/BlockTool chrome.
 */
import { createMemo, createSignal, onCleanup, onMount, type Accessor } from "solid-js"
import stripAnsi from "strip-ansi"
import { useSync } from "@tui/context/sync"
import { t } from "@tui/context/i18n"

export type FeedbackVerbosity = "min" | "normal" | "verbose"

export type WorktreeMeta = {
  progress?: string
  output?: string
  phase?: string
  elapsedMs?: number
  idleMs?: number
  timeoutMs?: number
  logPath?: string
  conflicts?: string[]
  cancelled?: boolean
  timedOut?: boolean
  ok?: boolean
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/** Normalize the tool metadata bag without trusting its shape. */
export function parseWorktreeMeta(value: Record<string, unknown> | undefined): WorktreeMeta {
  if (!value) return {}
  return {
    progress: str(value.progress),
    output: str(value.output),
    phase: str(value.phase),
    elapsedMs: num(value.elapsedMs),
    idleMs: num(value.idleMs),
    timeoutMs: num(value.timeoutMs),
    logPath: str(value.logPath),
    conflicts: Array.isArray(value.conflicts) ? value.conflicts.filter((item): item is string => typeof item === "string") : undefined,
    cancelled: value.cancelled === true,
    timedOut: value.timedOut === true,
    ok: typeof value.ok === "boolean" ? value.ok : undefined,
  }
}

export function useWorktreeProgress(props: {
  input: Accessor<Record<string, unknown>>
  metadata: Accessor<Record<string, unknown>>
  running: Accessor<boolean>
}) {
  const sync = useSync()
  const verbosity = createMemo<FeedbackVerbosity>(() => {
    const value = (sync.data.config as { feedback?: { verbosity?: string } } | undefined)?.feedback?.verbosity
    return value === "min" || value === "verbose" ? value : "normal"
  })

  const meta = createMemo(() => parseWorktreeMeta(props.metadata()))
  const output = createMemo(() => stripAnsi((meta().progress ?? meta().output ?? "").trim()))
  const [expanded, setExpanded] = createSignal(false)
  const lines = createMemo(() => output().split("\n").filter((line) => line.trim().length > 0))
  const visible = createMemo(() => {
    if (verbosity() === "min") return ""
    if (expanded() || verbosity() === "verbose") return output()
    return lines().slice(-8).join("\n")
  })
  const overflow = createMemo(() => verbosity() === "min" ? false : lines().length > 8)

  // Git can be silent for a minute; the elapsed clock must still move. The
  // component mounts when the call appears, so that is the stable start while
  // running (metadata updates used to reset the part's own start time).
  const [tick, setTick] = createSignal(0)
  onMount(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const mountedAt = Date.now()
  const elapsed = createMemo(() => {
    tick()
    const ms = props.running() ? Date.now() - mountedAt : meta().elapsedMs
    if (typeof ms !== "number" || ms < 0) return ""
    return t("tool.worktree.elapsed", { seconds: Math.round(ms / 1000) })
  })

  const action = createMemo(() => String(props.input().action ?? ""))
  const id = createMemo(() => {
    const value = props.input().id
    return value === undefined ? "" : String(value)
  })
  const title = createMemo(() => {
    const base = action() === "finish" ? t("tool.worktree.merge") : `worktree ${action()}`
    return id() ? `${base}: ${id()}` : base
  })
  const status = createMemo(() => {
    const value = meta()
    if (value.timedOut || value.phase === "timeout") return t("tool.worktree.timeout")
    if (value.cancelled || value.phase === "cancelled") return t("tool.worktree.cancelled")
    if (value.phase === "stall") return t("tool.worktree.stall")
    if (props.running()) return t("tool.worktree.running")
    if (value.ok === false) return t("tool.worktree.failed")
    return t("tool.worktree.done")
  })
  const conflicts = createMemo(() => (meta().conflicts ?? []).filter(Boolean))

  return {
    verbosity,
    meta,
    output,
    lines,
    visible,
    overflow,
    expanded,
    toggle: () => setExpanded((value) => !value),
    elapsed,
    title,
    status,
    conflicts,
  }
}

/**
 * The generic half of a streaming operation: verbosity-aware output, an
 * elapsed clock that keeps moving while the process is silent, and
 * expand/collapse. Used by operations that are not `worktree` (for example the
 * one-click commit) so every long action looks alive in both session views.
 */
export function useOperationProgress(props: {
  metadata: Accessor<Record<string, unknown>>
  running: Accessor<boolean>
}) {
  const sync = useSync()
  const verbosity = createMemo<FeedbackVerbosity>(() => {
    const value = (sync.data.config as { feedback?: { verbosity?: string } } | undefined)?.feedback?.verbosity
    return value === "min" || value === "verbose" ? value : "normal"
  })
  const meta = createMemo(() => props.metadata())
  const output = createMemo(() => {
    const progress = meta().progress
    const final = meta().output
    const value = typeof progress === "string" ? progress : typeof final === "string" ? final : ""
    return stripAnsi(value.trim())
  })
  const [expanded, setExpanded] = createSignal(false)
  const lines = createMemo(() => output().split("\n").filter((line) => line.trim().length > 0))
  const visible = createMemo(() => {
    if (verbosity() === "min") return ""
    if (expanded() || verbosity() === "verbose") return output()
    return lines().slice(-8).join("\n")
  })
  const overflow = createMemo(() => verbosity() === "min" ? false : lines().length > 8)
  const [tick, setTick] = createSignal(0)
  onMount(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const mountedAt = Date.now()
  const elapsed = createMemo(() => {
    tick()
    const ms = props.running() ? Date.now() - mountedAt : num(meta().elapsedMs)
    if (typeof ms !== "number" || ms < 0) return ""
    return t("tool.worktree.elapsed", { seconds: Math.round(ms / 1000) })
  })
  return {
    verbosity,
    meta,
    output,
    lines,
    visible,
    overflow,
    expanded,
    toggle: () => setExpanded((value) => !value),
    elapsed,
  }
}
