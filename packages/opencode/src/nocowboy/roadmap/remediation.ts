//
// nocowboy_change — an audit failure must produce a repair plan, not a note.
//
// The 2026-11-06 loop: audit #2 failed, re-opened 22 healthy features as
// `planned`, and the conductor had no instruction about who fixes what. The
// harness has four minds for a reason. This module turns the verifier's own
// failure report into a deterministic routing decision:
//
//   design/spec failure  -> architect (shape) -> planner (plan) -> worker
//   large item (epic)    -> planner -> worker
//   code/test/build      -> worker
//   always               -> reviewer
//
// The auto agent still dispatches the subagents (it owns the worktree), but it
// no longer decides from prose whether a failure is "architecture" or "a typo".
// The plan is stored on the feature and the continuation repeats it until the
// item is merged and the audit passes.
//
export type RemediationAgent = "architect" | "planner" | "worker" | "reviewer"

export interface FailedDirective {
  type: "file" | "grep" | "cmd" | "unknown"
  /** The verify path or command that failed. */
  target: string
  /** The verifier line, when one was printed. */
  output?: string
}

export interface RemediationPlan {
  reason: string
  failed: FailedDirective[]
  /** Ordered agents; always ends with reviewer. */
  agents: RemediationAgent[]
  /** Big enough to need a plan before code. */
  epic: boolean
}

export interface RemediationRecord extends RemediationPlan {
  at: string
  attempts: number
}

const MAX_ATTEMPTS = 3

/** The bits of a roadmap feature the router reads. */
export interface FeatureShape {
  title?: string
  verify?: unknown[]
  notes?: string
}

/** A feature with many proofs or an epic-shaped title needs planning first. */
export function isEpic(feature: Pick<FeatureShape, "title" | "verify"> | undefined): boolean {
  const verify = Array.isArray(feature?.verify) ? feature.verify.length : 0
  const text = String(feature?.title ?? "").toLowerCase()
  if (verify >= 10) return true
  return /\b(epic|migration|sweep|batch|phase|framework|platform|system|overhaul|rewrite)\b/.test(text)
}

function isDesignDoc(target: string): boolean {
  return /(^|\/)docs\/(adr|architecture)\//.test(target) || /(^|\/)(adr|architecture)[^/]*\.md$/.test(target)
}

function isSpecDoc(target: string): boolean {
  return /(^|\/)docs\/(specs?|features)\//.test(target) || /(^|\/)(spec|acceptance|roadmap)[^/]*\.md$/.test(target)
}

/**
 * Decide who repairs this failure. The rubric is intentionally about the
 * *artifact* that failed: a missing architecture/ADR is a design question; a
 * missing spec/roadmap proof is a planning question; a failed test, grep or
 * build is implementation. Unknown failures start at the top of the ladder.
 */
export function planRemediation(input: {
  feature?: FeatureShape
  failed: FailedDirective[]
  reason?: string
}): RemediationPlan {
  const failed = input.failed ?? []
  const epic = isEpic(input.feature)
  const design = failed.some((item) => item.type === "file" && isDesignDoc(item.target))
  const spec = failed.some((item) => item.type === "file" && isSpecDoc(item.target))
  const code = failed.some(
    (item) => item.type === "cmd" || item.type === "grep" || (item.type === "file" && !isDesignDoc(item.target) && !isSpecDoc(item.target)),
  )
  const unknown = failed.length === 0

  const agents: RemediationAgent[] = []
  if (design || unknown) agents.push("architect")
  if (spec || epic || unknown) {
    if (!agents.includes("planner")) agents.push("planner")
  }
  // A design/spec repair still needs code unless the only failure was a doc.
  if (code || (failed.length > 0 && !design && !spec) || unknown) {
    if (!agents.includes("worker")) agents.push("worker")
  }
  if (!agents.includes("worker") && !design && !spec) agents.push("worker")
  agents.push("reviewer")

  return {
    reason: (input.reason ?? "audit #2 failed").trim().slice(0, 500),
    failed: failed.slice(0, 12),
    agents,
    epic,
  }
}

/** Parse `❌ <type> <target>` lines under their `FAIL <id>` report. */
export function parseFailureBlocks(output: string): Map<string, FailedDirective[]> {
  const byFeature = new Map<string, FailedDirective[]>()
  let pending: FailedDirective[] = []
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
      continue
    }
    const directive = /^❌\s+(file|grep|cmd)\s+(.+)$/.exec(line)
    if (directive) {
      pending.push({ type: directive[1] as FailedDirective["type"], target: directive[2].trim(), output: line })
      continue
    }
    // A new feature header resets an unclaimed block: the verifier only prints
    // FAIL when the feature actually failed, so stale ❌ lines must not leak.
    if (/^[^\s✅❌].*\[v[^\]]+\]\s*$/.test(line)) pending = []
  }
  return byFeature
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

export function remediationRecord(plan: RemediationPlan, previousAttempts = 0, at = new Date().toISOString()): RemediationRecord {
  return { ...plan, at, attempts: previousAttempts + 1 }
}

export function remediationExhausted(record: Pick<RemediationRecord, "attempts">): boolean {
  return record.attempts >= MAX_ATTEMPTS
}

/** One line per agent, so the continuation can repeat the sequence verbatim. */
export function remediationSteps(plan: Pick<RemediationRecord, "agents" | "failed" | "reason">): string[] {
  const evidence = plan.failed.length > 0
    ? plan.failed.map((item) => `${item.type} ${item.target}`).join("; ")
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

export { MAX_ATTEMPTS }
