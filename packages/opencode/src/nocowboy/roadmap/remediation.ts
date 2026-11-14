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
  /** The cause is a human decision or a human-held resource, not code. */
  | "human"
  | "unknown"

/**
 * Who can move this failure: the harness or a person.
 *
 * `machine` is any failure a worker can fix and a verify directive can prove.
 * `human` is a cause the harness cannot obtain on its own: a credential, a
 * release, a destructive operation, an external access grant, a product call.
 * Running the machine ladder for a human cause spends three attempts on work
 * that cannot succeed and then reports "failed 3 times" instead of "this
 * needs you" (2026-11-14).
 */
export type BlockKind = "machine" | "human"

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
  /** Who can move the failure; see `classifyBlockKind`. */
  kind: BlockKind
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
  /** The ladder this attempt actually ran (differs per attempt; see `remediationStrategy`). */
  strategy?: RemediationAgent[]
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
 * Causes the harness cannot obtain by acting. The list is deliberately short
 * and explicit: a false match costs a pause, a missed match costs three wasted
 * attempts and a misleading "blocked" (ADR-024).
 */
const HUMAN_CAUSES: readonly RegExp[] = [
  /\bcredential|\bsecret\b|api[ _-]?key|access[ _-]?token|password|passphrase/i,
  /\brelease\b|\bpublish\b|\bdeploy\b|registry|npm publish|docker push/i,
  /\bdelete\b|\bdrop\b|destroy|purge|force[- ]push|rm -rf|truncate table/i,
  /access denied|permission denied|\b403\b|forbidden|\blogin\b|2fa|otp/i,
  /product decision|owner decision|needs approval|awaiting approval|please decide/i,
]

/**
 * Classify the cause, not the count. Any human pattern matched against the
 * reason, a directive target or its evidence wins over machine evidence.
 * With no evidence at all (an interrupted audit, no verdict) the kind is
 * `machine`: the attempt guard is already keyed by HEAD, and escalating a
 * timeout would be noise.
 */
export function classifyBlockKind(input: { failed: FailedDirective[]; reason?: string }): BlockKind {
  const texts = [
    input.reason ?? "",
    ...input.failed.flatMap((item) => [item.target, item.detail ?? "", item.output ?? ""]),
  ]
  const matched = texts.some((text) => text.length > 0 && HUMAN_CAUSES.some((cause) => cause.test(text)))
  return matched ? "human" : "machine"
}

/**
 * The ladder for one attempt. A human cause has no ladder (the run cannot act);
 * the second attempt diagnoses before it edits, and the third only re-verifies,
 * so three attempts are three strategies rather than one repeated three times.
 */
export function remediationStrategy(
  plan: Pick<RemediationPlan, "kind" | "agents">,
  attempt: number,
): RemediationAgent[] {
  if (plan.kind === "human") return []
  if (attempt <= 1) return [...plan.agents]
  if (attempt === 2) {
    const ladder = ["architect" as const, ...plan.agents]
    return ladder.filter((agent, index) => ladder.indexOf(agent) === index)
  }
  return []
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

  const kind = classifyBlockKind({ failed, ...(input.reason ? { reason: input.reason } : {}) })
  return {
    kind,
    reason: (input.reason ?? "completion-audit failed").trim().slice(0, 500),
    why,
    failed: failed.slice(0, 12),
    // A human cause gets no machine ladder: the escalation is the action.
    agents: kind === "human" ? [] : agents,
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
  const attempts = previousAttempts + 1
  return { ...plan, at, attempts, strategy: remediationStrategy(plan, attempts) }
}

export function remediationExhausted(record: Pick<RemediationRecord, "attempts">): boolean {
  return record.attempts >= MAX_ATTEMPTS
}

/**
 * One line per step, for the attempt that is about to run. The strategy differs
 * per attempt, so a continuation cannot replay the previous ladder verbatim.
 */
export function remediationSteps(plan: Pick<RemediationRecord, "kind" | "agents" | "failed" | "reason">, attempt = 1): string[] {
  const evidence =
    plan.failed.length > 0
      ? plan.failed.map((item) => `${item.type} ${item.target}${item.kind ? ` [${item.kind}]` : ""}`).join("; ")
      : plan.reason
  const steps: string[] = []
  let n = 1
  if (plan.kind === "human") {
    steps.push(`1. human — this failure needs a decision or a resource the harness does not hold; it is escalated, not retried. Evidence: ${evidence}`)
    return steps
  }
  if (attempt >= 3) {
    steps.push(`1. re-verify — re-run the exact failing directive on the audited HEAD; a pass means a flaky gate and the item returns to the audit, a fail means the escalation stands. Evidence: ${evidence}`)
    return steps
  }
  for (const agent of remediationStrategy(plan, attempt)) {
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

/**
 * A filed-later escalation marker. `archive.ts` writes it (roadmap data), and
 * `audit.ts` files it (`nutausik_escalate`) and stamps `escalated_at`, so the
 * two halves stay separate: a data write never performs a tool call, and an
 * audit wave never re-files the same state.
 */
export type EscalationSeverity = "P0" | "P1"

export interface EscalationPending {
  kind: BlockKind
  severity: EscalationSeverity
  at: string
  attempts?: number
}

export function escalationPendingOf(feature: unknown): EscalationPending | undefined {
  const record = remediationOf(feature) as (RemediationRecord & { escalation_pending?: unknown }) | undefined
  const value = record?.escalation_pending
  if (!value || typeof value !== "object") return undefined
  const pending = value as Partial<EscalationPending>
  if (pending.kind !== "machine" && pending.kind !== "human") return undefined
  if (pending.severity !== "P0" && pending.severity !== "P1") return undefined
  if (typeof pending.at !== "string") return undefined
  return {
    kind: pending.kind,
    severity: pending.severity,
    at: pending.at,
    ...(typeof pending.attempts === "number" ? { attempts: pending.attempts } : {}),
  }
}

export function escalatedAtOf(feature: unknown): string | undefined {
  const record = remediationOf(feature) as (RemediationRecord & { escalated_at?: unknown }) | undefined
  return typeof record?.escalated_at === "string" ? record.escalated_at : undefined
}

/** Mark the state for a later escalation, unless one is already recorded. */
export function markEscalationPending(feature: unknown, pending: EscalationPending): boolean {
  if (!feature || typeof feature !== "object") return false
  if (escalatedAtOf(feature) || escalationPendingOf(feature)) return false
  const record = remediationOf(feature)
  if (!record) return false
  ;(record as RemediationRecord & { escalation_pending?: EscalationPending }).escalation_pending = pending
  setRemediation(feature, record)
  return true
}

/** Record that the escalation was filed, so the next wave does not repeat it. */
export function markEscalated(feature: unknown, at: string, id?: string): void {
  const record = remediationOf(feature)
  if (!record) return
  const next = record as RemediationRecord & { escalation_pending?: EscalationPending; escalated_at?: string; escalation_id?: string }
  next.escalated_at = at
  if (id) next.escalation_id = id
  delete next.escalation_pending
  setRemediation(feature, next)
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
