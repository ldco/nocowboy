/**
 * Completion audit scope: full completion sweep vs scoped dependency-boundary check.
 *
 * Full completion audits are expensive: they execute every done + merged
 * feature's proof. That cost is paid once, when a run actually finishes.
 * A dependency boundary only needs to know whether the work merged since the
 * last passing audit (plus the features that depend on it one hop away) still
 * holds — it is an early signal, never a promotion.
 *
 * The scope is a pure function of the roadmap rows, so the same tree always
 * yields the same scope and the scope can be recorded verbatim in the verdict.
 */

import { normalizeStatus } from "@/nocowboy/roadmap/status"
import { hasRunnableVerify, runnableVerifyCount } from "@/nocowboy/roadmap/verify"

export type AuditMode = "full" | "scoped" | "completion"

/** The subset of a roadmap row the scope computation reads. */
export interface ScopeFeature {
  id?: unknown
  status?: unknown
  depends_on?: unknown
  dependsOn?: unknown
  verify?: unknown
  review?: { audit?: { ok?: unknown }; merged_sha?: unknown }
}

export interface AuditScope {
  mode: AuditMode
  /** Feature ids whose proof this audit runs, in roadmap order. */
  features: string[]
  /** Merged features not covered by a passing audit yet. */
  mergedSinceLast: string[]
  /** One-hop dependents of `mergedSinceLast` whose own proof is re-run. */
  dependents: string[]
  /** Deterministic, human-readable explanation recorded in the verdict. */
  reason: string
}

export function idOf(feature: unknown): string | undefined {
  if (!feature || typeof feature !== "object") return undefined
  const id = (feature as { id?: unknown }).id
  return typeof id === "string" && id.length > 0 ? id : undefined
}

/** The declared prerequisites of a row (both schema spellings). */
export function depsOf(feature: unknown): string[] {
  if (!feature || typeof feature !== "object") return []
  const item = feature as { depends_on?: unknown; dependsOn?: unknown }
  const raw = item.depends_on ?? item.dependsOn
  if (!Array.isArray(raw)) return []
  return raw.filter((dep): dep is string => typeof dep === "string" && dep.length > 0)
}

export function statusOf(feature: unknown): string {
  if (!feature || typeof feature !== "object") return ""
  return normalizeStatus((feature as { status?: unknown }).status) ?? ""
}

/** A merged row whose commit is real (`review.merged_sha`), not a legacy row. */
export function isRealMerge(feature: unknown): boolean {
  if (!feature || typeof feature !== "object") return false
  const review = (feature as { review?: { merged_sha?: unknown } }).review
  return typeof review?.merged_sha === "string" && review.merged_sha.length > 0
}

/**
 * A merged feature is covered when a passing audit (full or scoped) has
 * verified it. The status stays `merged` until a full sweep promotes it; the
 * audit record is what makes a boundary check idempotent instead of repeating
 * the same directives on every turn.
 */
export function audited(feature: unknown): boolean {
  if (!feature || typeof feature !== "object") return false
  const audit = (feature as { review?: { audit?: { ok?: unknown } } }).review?.audit
  return audit?.ok === true
}

/** Proofs a full-or-scoped audit would execute for one feature. */
export function directiveCount(feature: unknown): number {
  const runnable = runnableVerifyCount(feature)
  if (runnable > 0) return runnable
  // A real merge with no runnable proof still costs the synthetic gate that
  // refuses to promote it.
  return isRealMerge(feature) && !hasRunnableVerify(feature) ? 1 : 0
}

export function countDirectives(features: readonly ScopeFeature[], ids: readonly string[]): number {
  const wanted = new Set(ids)
  let total = 0
  for (const feature of features) {
    const id = idOf(feature)
    if (!id || !wanted.has(id)) continue
    total += directiveCount(feature)
  }
  return total
}

function orderedIds(features: readonly ScopeFeature[], wanted: Set<string>): string[] {
  const ids: string[] = []
  for (const feature of features) {
    const id = idOf(feature)
    if (id && wanted.has(id)) ids.push(id)
  }
  return ids
}

/**
 * Compute the audit scope for a roadmap.
 *
 * - `full`: every done and merged feature — the explicit whole-roadmap sweep
 *   (`--all`). It is requested, never implicit: resuming a run must not pay for
 *   the whole archive.
 * - `scoped`: merged features no passing audit covers yet, plus their declared
 *   one-hop dependents that are themselves done or merged. A dependent is
 *   pulled in because a new merge changed the surface under it: that is the
 *   regression a boundary check exists to catch.
 * - `completion`: the same dependency boundary, but over EVERY merged row, not
 *   only the unaudited ones — this run is the one that promotes them to `done`,
 *   so each of them must have its own proof executed in this audit. Done
 *   features that no merge touched are not re-run: that is what made finishing
 *   a run cost as much as auditing the whole archive.
 */
export function computeAuditScope(features: readonly ScopeFeature[], options: { mode: AuditMode }): AuditScope {
  if (options.mode === "full") {
    const ids = orderedIds(
      features,
      new Set(
        features
          .filter((feature) => {
            const status = statusOf(feature)
            return status === "done" || status === "merged"
          })
          .map((feature) => idOf(feature))
          .filter((id): id is string => typeof id === "string"),
      ),
    )
    return {
      mode: "full",
      features: ids,
      mergedSinceLast: [],
      dependents: [],
      reason: `completion audit: every done and merged feature (${ids.length})`,
    }
  }

  const rows = features.filter((feature): feature is ScopeFeature => !!feature && typeof feature === "object")
  // A completion audit promotes, so it covers every merged row: an item whose
  // earlier scoped PASS recorded an early signal was never promoted, and only
  // this audit can move it to done.
  const wantsPromotion = options.mode === "completion"
  const mergedSinceLast = orderedIds(
    rows,
    new Set(
      rows
        .filter((feature) => statusOf(feature) === "merged" && (wantsPromotion || !audited(feature)))
        .map((feature) => idOf(feature))
        .filter((id): id is string => typeof id === "string"),
    ),
  )
  const changed = new Set(mergedSinceLast)
  const dependentSet = new Set<string>()
  if (changed.size > 0) {
    for (const feature of rows) {
      const status = statusOf(feature)
      if (status !== "done" && status !== "merged") continue
      const id = idOf(feature)
      if (!id || changed.has(id)) continue
      if (depsOf(feature).some((dep) => changed.has(dep))) dependentSet.add(id)
    }
  }
  const dependents = orderedIds(rows, dependentSet)
  const all = orderedIds(rows, new Set([...mergedSinceLast, ...dependents]))
  const listed = (ids: string[]) => (ids.length > 0 ? ids.join(", ") : "none")
  return {
    mode: options.mode,
    features: all,
    mergedSinceLast,
    dependents,
    reason: wantsPromotion
      ? `completion audit: ${mergedSinceLast.length} merged feature(s) awaiting promotion (${listed(mergedSinceLast)})` +
        ` + ${dependents.length} one-hop dependent(s) (${listed(dependents)})`
      : `boundary audit: ${mergedSinceLast.length} merged since the last passing audit (${listed(mergedSinceLast)})` +
        ` + ${dependents.length} one-hop dependent(s) (${listed(dependents)})`,
  }
}


/**
 * Decide which audit mode may run now.
 *
 * The completion audit is the only promotion path, and its moment is fixed by
 * the canon: it runs "when the roadmap run has drained"
 * (`docs/reference/audit-terminology.md`). This function is the ONE gate every
 * entry point calls — the agent tool, the CLI, the `/completion-audit` slash
 * command, the merge-queue drain and `runIfDue` — because a rule repeated at
 * five call sites is exactly how the PM4 incident of 2026-11-14 happened: an
 * agent called `completion_audit(action="run")` while 87 items were startable
 * and 37 merged rows were promoted mid-plan.
 *
 * - drained (`actionable` empty): the requested mode runs; the default is
 *   `completion`.
 * - not drained: `scoped` always runs — it is the dependency-boundary check
 *   and it never promotes.
 * - not drained + `completion`/`full` requested: refused unless `force`.
 * - not drained + nothing requested: downgraded to `scoped` with a note.
 */
interface AuditModeRequest {
  /** Mode the caller asked for; `undefined` lets the plan decide. */
  requested?: AuditMode
  /** Deliberate override of the drain gate (the tool's `force`). */
  force?: boolean
  /** Ids the run can start right now (`RoadmapSummary.actionable`). */
  actionable: readonly string[]
}

type AuditModeDecision =
  | { ok: true; mode: AuditMode; downgradedFrom?: AuditMode; note?: string }
  | { ok: false; reason: string; startable: string[] }

/** How many startable ids a decision names before eliding the rest. */
const STARTABLE_SAMPLE = 8

function startableList(ids: readonly string[]): string {
  if (ids.length === 0) return "none"
  if (ids.length <= STARTABLE_SAMPLE) return ids.join(", ")
  return `${ids.slice(0, STARTABLE_SAMPLE).join(", ")} … +${ids.length - STARTABLE_SAMPLE} more`
}

export function resolveAuditMode(input: AuditModeRequest): AuditModeDecision {
  const startable = [...input.actionable]
  const requested = input.requested
  // Drained: the promotion moment the canon names.
  if (startable.length === 0) return { ok: true, mode: requested ?? "completion" }
  // The boundary check never promotes, so it is always allowed mid-plan.
  if (requested === "scoped") return { ok: true, mode: "scoped" }
  if (input.force) return { ok: true, mode: requested ?? "completion" }
  if (requested === undefined) {
    return {
      ok: true,
      mode: "scoped",
      downgradedFrom: "completion",
      note:
        `mode scoped: ${startable.length} startable item(s) remain (${startableList(startable)}); ` +
        `the completion audit that promotes merged rows runs only when the run has drained`,
    }
  }
  return {
    ok: false,
    startable,
    reason:
      `completion audit refused: the plan still has ${startable.length} startable item(s) (${startableList(startable)}). ` +
      `The ${requested === "full" ? "full sweep" : "completion audit"} promotes merged rows and runs only when the run has drained. ` +
      `Run with scope="scoped" for the dependency-boundary check, or force=true to override deliberately.`,
  }
}
