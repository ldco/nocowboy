//
// nocowboy_change — an audit failure must produce a repair plan, not a note.
//
// The 2026-11-06 loop: completion-audit failed, re-opened 22 healthy features as
// `planned`, and the conductor had no instruction about who fixes what. The
// harness has four minds for a reason. This module turns the verifier's own
// failure report into a deterministic routing decision.
//
// The classifier reads the failing directive AND its output: a missing ADR is
// a design question, a missing spec is a planning question, a type/test/build
// failure is implementation. Mixed or unrecognized evidence fails OPEN to the
// full ladder (architect -> planner -> worker -> reviewer) instead of guessing
// a short one: a wasted agent pass costs time, a skipped diagnosis costs days.
//
export type RemediationAgent = "architect" | "planner" | "worker" | "reviewer"

/** What the failed directive actually proves. */
export type FailureKind =
  | "missing-doc"
  | "spec"
  | "type-error"
  | "test-failure"
  | "build-failure"
  | "grep-mismatch"
  | "missing-module"
  | "unknown"

export interface FailedDirective {
  type: "file" | "grep" | "cmd" | "unknown"
  /** The verify path or command that failed. */
  target: string
  /** The verifier line that reported the failure, when one was printed. */
  output?: string
  /** Classified from the directive and the lines under it. */
  kind?: FailureKind
  /** The verifier's evidence lines under the directive (bounded). */
  detail?: string
}

export interface RemediationPlan {
  reason: string
  /** One human-readable sentence naming the evidence behind the route. */
  why: string
  failed: FailedDirective[]
  /** Ordered agents; always ends with reviewer. */
  agents: RemediationAgent[]
  /** Big enough (or load-bearing enough) to need a plan before code. */
  epic: boolean
}

export interface RemediationRecord extends RemediationPlan {
  at: string
  attempts: number
}

const MAX_ATTEMPTS = 3
const MAX_DETAIL = 1200

export interface FeatureShape {
  title?: string
  verify?: unknown[]
  notes?: string
}

/**
 * A feature is epic-shaped when it carries many proofs, its title names a
 * sweeping change, or enough other features depend on it that a wrong fix has
 * blast radius. `dependents` comes from the roadmap, not from prose.
 */
export function isEpic(feature: Pick<FeatureShape, "title" | "verify"> | undefined, dependents = 0): boolean {
  const verify = Array.isArray(feature?.verify) ? feature.verify.length : 0
  const text = String(feature?.title ?? "").toLowerCase()
  if (verify >= 10 || dependents >= 3) return true
  return /\b(epic|migration|sweep|batch|phase|framework|platform|system|overhaul|rewrite)\b/.test(text)
}

function isDesignDoc(target: string): boolean {
  return /(^|\/)docs\/(adr|architecture)\//.test(target) || /(^|\/)(adr|architecture)[^/]*\.md$/.test(target)
}

function isSpecDoc(target: string): boolean {
  return /(^|\/)docs\/(specs?|features)\//.test(target) || /(^|\/)(spec|acceptance|roadmap)[^/]*\.md$/.test(target)
}

/** Classify a directive from its type, path and the verifier's evidence. */
export function classifyFailure(item: Pick<FailedDirective, "type" | "target" | "detail">): FailureKind {
  const detail = String(item.detail ?? "").toLowerCase()
  const target = String(item.target ?? "")
  if (item.type === "file") {
    if (isDesignDoc(target)) return "missing-doc"
    if (isSpecDoc(target)) return "spec"
    if (/cannot find module|no such file|enoent/.test(detail)) return "missing-module"
    return "unknown"
  }
  if (item.type === "grep") return "grep-mismatch"
  if (item.type === "cmd") {
    if (/error ts\d+|ts\d{4}|typecheck/.test(detail)) return "type-error"
    if (/assertionerror|expect\(|test failed|✗|✕|failing tests?|failed \(\d+\)/.test(detail)) return "test-failure"
    if (/\bbuild\b|bundle|budget|rollup|vite build|compilation/.test(detail)) return "build-failure"
    return "unknown"
  }
  return "unknown"
}

/**
 * Decide who repairs this failure. Routing is driven by the classified kinds;
 * any ambiguity fails open to the full ladder. The reviewer is always last.
 */
export function planRemediation(input: {
  feature?: FeatureShape
  failed: FailedDirective[]
  reason?: string
  /** How many other features declare this one as a dependency. */
  dependents?: number
}): RemediationPlan {
  const failed = (input.failed ?? []).map((item) => ({ ...item, kind: item.kind ?? classifyFailure(item) }))
  const epic = isEpic(input.feature, input.dependents ?? 0)
  const kinds = new Set(failed.map((item) => item.kind))
  const design = kinds.has("missing-doc")
  const spec = kinds.has("spec")
  const code =
    kinds.has("type-error") ||
    kinds.has("test-failure") ||
    kinds.has("build-failure") ||
    kinds.has("grep-mismatch") ||
    kinds.has("missing-module")
  // No evidence, or evidence that points in more than one direction, is not a
  // licence to guess a short route: run the full diagnosis.
  const ambiguous = failed.length === 0 || kinds.has("unknown") || (design && code) || (spec && code)

  const agents: RemediationAgent[] = []
  if (ambiguous || design) agents.push("architect")
  if (ambiguous || spec || epic) {
    if (!agents.includes("planner")) agents.push("planner")
  }
  if (ambiguous || code) {
    if (!agents.includes("worker")) agents.push("worker")
  }
  if (!agents.includes("worker") && !design && !spec) agents.push("worker")
  agents.push("reviewer")

  const why = failed.length === 0
    ? "the verifier named no failed directive; diagnose before choosing a fix"
    : Array.from(kinds)
        .filter((kind): kind is FailureKind => !!kind)
        .map((kind) => {
          const sample = failed.find((item) => item.kind === kind)
          return `${kind}${sample ? ` (${sample.type} ${sample.target})` : ""}`
        })
        .join("; ")

  return {
    reason: (input.reason ?? "completion-audit failed").trim().slice(0, 500),
    why,
    failed: failed.slice(0, 12),
    agents,
    epic,
  }
}

/**
 * Parse `❌ <type> <target>` lines under their `FAIL <id>` report, collecting
 * the indented evidence lines that follow each directive.
 */
export function parseFailureBlocks(output: string): Map<string, FailedDirective[]> {
  const byFeature = new Map<string, FailedDirective[]>()
  let pending: FailedDirective[] = []
  let current: FailedDirective | undefined
  for (const raw of output.split("\n")) {
    const line = raw.trim()
    const fail = /^FAIL\s+(.+)$/.exec(line)
    if (fail) {
      const ids = fail[1].split(",").map((id) => id.trim()).filter(Boolean)
      if (ids.length > 0) {
        for (const id of ids) {
          const existing = byFeature.get(id) ?? []
          byFeature.set(id, [...existing, ...pending].slice(0, 20))
        }
      }
      pending = []
      current = undefined
      continue
    }
    const directive = /^❌\s+(file|grep|cmd)\s+(.+)$/.exec(line)
    if (directive) {
      current = { type: directive[1] as FailedDirective["type"], target: directive[2].trim(), output: line }
      pending.push(current)
      continue
    }
    // A feature header ends an unclaimed block: the verifier only prints FAIL
    // when the feature failed, so stale ❌ lines must not leak into the next.
    if (/^[^\s✅❌].*\[v[^\]]+\]\s*$/.test(line)) {
      pending = []
      current = undefined
      continue
    }
    if (current && line.length > 0) {
      const detail = current.detail ? current.detail + "\n" + line : line
      current.detail = detail.slice(0, MAX_DETAIL)
    }
  }
  return byFeature
}

export function remediationRecord(plan: RemediationPlan, previousAttempts = 0, at = new Date().toISOString()): RemediationRecord {
  return { ...plan, at, attempts: previousAttempts + 1 }
}

export function remediationExhausted(record: Pick<RemediationRecord, "attempts">): boolean {
  return record.attempts >= MAX_ATTEMPTS
}

/** One line per agent, so the continuation can repeat the sequence verbatim. */
export function remediationSteps(plan: Pick<RemediationRecord, "agents" | "failed" | "reason">): string[] {
  const evidence =
    plan.failed.length > 0
      ? plan.failed.map((item) => `${item.type} ${item.target}${item.kind ? ` [${item.kind}]` : ""}`).join("; ")
      : plan.reason
  const steps: string[] = []
  let n = 1
  for (const agent of plan.agents) {
    if (agent === "architect") {
      steps.push(`${n++}. architect — diagnose the design/contract failure and write the decision in docs/adr (worktree), citing the evidence: ${evidence}`)
    } else if (agent === "planner") {
      steps.push(`${n++}. planner — turn the decision into a concrete spec with acceptance criteria and the files in scope (worktree); no code. Evidence: ${evidence}`)
    } else if (agent === "worker") {
      steps.push(`${n++}. worker — implement the fix in the SAME worktree, re-run the failing directive and the project gates, and report proof. Evidence: ${evidence}`)
    } else {
      steps.push(`${n++}. reviewer — verify the fix against the evidence and the original acceptance criteria; PASS is required before approve. Evidence: ${evidence}`)
    }
  }
  return steps
}

/** Read a repair plan without `as any` at every call site. */
export function remediationOf(feature: unknown): RemediationRecord | undefined {
  if (!feature || typeof feature !== "object") return undefined
  const value = (feature as { remediation?: unknown }).remediation
  if (!value || typeof value !== "object") return undefined
  return value as RemediationRecord
}

export function setRemediation(feature: unknown, record: RemediationRecord): void {
  if (!feature || typeof feature !== "object") return
  ;(feature as { remediation?: RemediationRecord }).remediation = record
}

export function clearRemediation(feature: unknown): void {
  if (!feature || typeof feature !== "object") return
  delete (feature as { remediation?: RemediationRecord }).remediation
}

/** Attempts survive a merge, so a repeated audit failure is still capped. */
export function remediationAttempts(feature: unknown): number {
  if (!feature || typeof feature !== "object") return 0
  const value = (feature as { remediation_attempts?: unknown }).remediation_attempts
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

export function setRemediationAttempts(feature: unknown, attempts: number): void {
  if (!feature || typeof feature !== "object") return
  ;(feature as { remediation_attempts?: number }).remediation_attempts = attempts
}

export function clearRemediationAttempts(feature: unknown): void {
  if (!feature || typeof feature !== "object") return
  delete (feature as { remediation_attempts?: number }).remediation_attempts
}

export { MAX_ATTEMPTS }
