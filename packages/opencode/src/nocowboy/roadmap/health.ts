/**
 * Roadmap health — the structural gate before a run starts or resumes.
 *
 * `docs/roadmap.json` is edited by humans, agents and generators. A typo in a
 * dependency, a duplicate id or an unknown status does not fail loudly: the
 * scheduler simply never schedules the item, or queues work whose prerequisite
 * can never finish. The conductor then works on the wrong thing while the
 * roadmap looks fine. This validator makes that state visible and blocks the
 * run until it is fixed (or reports non-blocking warnings before starting).
 *
 * The canonical project-side validator lives in `scripts/lib/roadmap-types.ts`
 * and runs at generate/audit time. This one is the runtime gate: it must work
 * in any project, with or without that script, and it additionally detects
 * dependency cycles and id collisions that would make two items share one
 * worktree.
 */

import { TERMINAL_STATUSES, isKnownStatus, normalizeStatus } from "./status"
import { normalizeID } from "./id"
import { mergeRoadmaps, readRoadmapPair, type RoadmapFile } from "./archive"

export type RoadmapSeverity = "error" | "warning"

export interface RoadmapIssue {
  severity: RoadmapSeverity
  /** Stable machine code (`duplicate-id`, `unknown-status`, ...). */
  code: string
  /** Feature id, when the issue belongs to one. */
  id?: string
  detail: string
  /** The exact action that fixes it. */
  fix?: string
}

export interface RoadmapHealth {
  /** No blocking errors. Warnings do not block. */
  ok: boolean
  total: number
  /** Counts by normalized status, plus `unknown` for corrupt rows. */
  counts: Record<string, number>
  errors: RoadmapIssue[]
  warnings: RoadmapIssue[]
}

const VERIFY_TYPES = new Set(["file", "grep", "test", "typecheck", "cmd", "agent", "overseer", "reviewer"])

/** Statuses that can never become `done`, so a dependency on them never clears. */
const DEAD_DEP_STATUSES = new Set(["abandoned", "removed", "cancelled"])

/** Statuses that no longer need scheduling: cycles/deps among them are history. */
const INACTIVE_STATUSES = new Set(["done", "abandoned", "removed", "cancelled"])

function isActive(status: string | undefined): boolean {
  return status !== undefined && !INACTIVE_STATUSES.has(status)
}

function blank(): RoadmapHealth {
  return { ok: true, total: 0, counts: {}, errors: [], warnings: [] }
}

function push(health: RoadmapHealth, issue: RoadmapIssue): void {
  if (issue.severity === "error") health.errors.push(issue)
  else health.warnings.push(issue)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Parse and validate a roadmap document. Pure: no filesystem, no git. */
export function validateRoadmap(data: unknown): RoadmapHealth {
  const health = blank()
  if (!isObject(data)) {
    push(health, {
      severity: "error",
      code: "roadmap-not-object",
      detail: "the roadmap document is not a JSON object",
      fix: "restore docs/roadmap.json to a valid object with a features array",
    })
    health.ok = false
    return health
  }

  const rawVersions = data.versions
  if (rawVersions !== undefined && !Array.isArray(rawVersions)) {
    push(health, {
      severity: "error",
      code: "versions-not-array",
      detail: "`versions` is present but is not an array",
      fix: "make versions an array of { tag, date, description } entries",
    })
  } else if (!Array.isArray(rawVersions) || rawVersions.length === 0) {
    push(health, {
      severity: "warning",
      code: "versions-empty",
      detail: "`versions` is missing or empty; generated docs and changelog grouping will be incomplete",
      fix: "add at least one version entry to docs/roadmap.json",
    })
  }

  const rawFeatures = data.features
  if (rawFeatures !== undefined && !Array.isArray(rawFeatures)) {
    push(health, {
      severity: "error",
      code: "features-not-array",
      detail: "`features` is present but is not an array",
      fix: "make features an array of roadmap entries",
    })
    health.ok = false
    return health
  }
  const features = Array.isArray(rawFeatures) ? rawFeatures : []
  health.total = features.length

  const ids = new Set<string>()
  const slugOwner = new Map<string, string>()
  const depsById = new Map<string, string[]>()
  const statusById = new Map<string, string | undefined>()

  for (let index = 0; index < features.length; index++) {
    const feature = features[index]
    if (!isObject(feature)) {
      push(health, {
        severity: "error",
        code: "feature-not-object",
        detail: `features[${index}] is not an object`,
        fix: "remove it or make it a roadmap feature object",
      })
      continue
    }
    const rawId = feature.id
    if (typeof rawId !== "string" || rawId.trim().length === 0) {
      push(health, {
        severity: "error",
        code: "missing-id",
        detail: `features[${index}] has no usable id`,
        fix: 'give the feature a non-empty string "id"',
      })
      continue
    }
    const id = rawId
    const where = `feature "${id}"`
    if (ids.has(id)) {
      push(health, {
        severity: "error",
        code: "duplicate-id",
        id,
        detail: `${where} appears more than once`,
        fix: "give every feature a unique id",
      })
      continue
    }
    ids.add(id)

    const slug = normalizeID(id)
    if (!slug) {
      push(health, {
        severity: "error",
        code: "unsafe-id",
        id,
        detail: `${where} cannot be used as a worktree directory and branch name`,
        fix: "use letters, digits, dot, dash and underscore; no `..` and no trailing `.lock`",
      })
    } else {
      const owner = slugOwner.get(slug)
      if (owner) {
        push(health, {
          severity: "error",
          code: "id-collision",
          id,
          detail: `${where} and "${owner}" both normalize to "${slug}", so they would share one worktree`,
          fix: "rename one of the ids so their normalized slugs differ",
        })
      } else {
        slugOwner.set(slug, id)
      }
    }

    const status = normalizeStatus(feature.status)
    statusById.set(id, status)
    if (!isKnownStatus(feature.status)) {
      push(health, {
        severity: "error",
        code: "unknown-status",
        id,
        detail: `${where} has status ${JSON.stringify(feature.status)}, which the scheduler cannot act on`,
        fix: "use one of: done, in_review, merged, in_progress, planned, blocked, abandoned, removed, cancelled",
      })
    } else if (status) {
      health.counts[status] = (health.counts[status] ?? 0) + 1
    } else {
      health.counts.unknown = (health.counts.unknown ?? 0) + 1
    }

    if (typeof feature.title !== "string" || feature.title.trim().length === 0) {
      push(health, {
        severity: "warning",
        code: "missing-title",
        id,
        detail: `${where} has no title; the roadmap and generated docs will show only the id`,
        fix: "add a human-readable title",
      })
    }

    const rawDeps = feature.depends_on ?? feature.dependsOn
    const deps: string[] = []
    if (rawDeps !== undefined) {
      if (!Array.isArray(rawDeps)) {
        push(health, {
          severity: "error",
          code: "deps-not-array",
          id,
          detail: `${where} has depends_on that is not an array`,
          fix: "make depends_on an array of feature ids",
        })
      } else {
        const seen = new Set<string>()
        for (const dep of rawDeps) {
          if (typeof dep !== "string" || dep.trim().length === 0) {
            push(health, {
              severity: "error",
              code: "invalid-dep",
              id,
              detail: `${where} has a non-string depends_on entry`,
              fix: "list only feature ids in depends_on",
            })
            continue
          }
          if (dep === id) {
            push(health, {
              severity: "error",
              code: "self-dependency",
              id,
              detail: `${where} depends on itself`,
              fix: "remove the self-reference",
            })
            continue
          }
          if (seen.has(dep)) {
            push(health, {
              severity: "warning",
              code: "duplicate-dep",
              id,
              detail: `${where} lists dependency "${dep}" more than once`,
              fix: "remove the duplicate entry",
            })
            continue
          }
          seen.add(dep)
          deps.push(dep)
        }
      }
    }
    depsById.set(id, deps)

    const verify = feature.verify
    if (verify !== undefined) {
      if (!Array.isArray(verify)) {
        push(health, {
          severity: "error",
          code: "verify-not-array",
          id,
          detail: `${where} has verify that is not an array`,
          fix: "make verify an array of directives",
        })
      } else {
        for (let v = 0; v < verify.length; v++) {
          const directive = verify[v]
          const base = `${where} verify[${v}]`
          if (!isObject(directive) || typeof directive.type !== "string") {
            push(health, {
              severity: "error",
              code: "invalid-verify",
              id,
              detail: `${base} has no directive type`,
              fix: "every verify entry needs a type",
            })
            continue
          }
          if (!VERIFY_TYPES.has(directive.type)) {
            push(health, {
              severity: "error",
              code: "unknown-verify-type",
              id,
              detail: `${base} has unknown type "${directive.type}"`,
              fix: `use one of: ${[...VERIFY_TYPES].join(", ")}`,
            })
            continue
          }
          if (["file", "grep", "test"].includes(directive.type) && typeof directive.path !== "string") {
            push(health, {
              severity: "error",
              code: "verify-missing-path",
              id,
              detail: `${base} ("${directive.type}") requires a path`,
              fix: 'add "path": "<repo-relative file or directory>"',
            })
          }
          if (directive.type === "grep" && typeof directive.pattern !== "string") {
            push(health, {
              severity: "error",
              code: "verify-missing-pattern",
              id,
              detail: `${base} ("grep") requires a pattern`,
              fix: 'add "pattern": "<regular expression>"',
            })
          }
          if (directive.type === "cmd" && typeof directive.command !== "string" && typeof directive.path !== "string") {
            push(health, {
              severity: "error",
              code: "verify-missing-command",
              id,
              detail: `${base} ("cmd") requires a command or path`,
              fix: 'add "command": "<shell command>"',
            })
          }
        }
      }
    }

    const acceptance = feature.acceptance_criteria
    if (acceptance !== undefined && !Array.isArray(acceptance)) {
      push(health, {
        severity: "error",
        code: "acceptance-not-array",
        id,
        detail: `${where} has acceptance_criteria that is not an array`,
        fix: "make acceptance_criteria an array",
      })
    }

    const review = isObject(feature.review) ? feature.review : undefined
    if (status === "in_review" && typeof review?.started_at !== "string") {
      push(health, {
        severity: "warning",
        code: "review-trail-missing",
        id,
        detail: `${where} is in_review without review.started_at`,
        fix: "the reviewer stage has no start time; re-run worktree(action=\"review\") to repair the trail",
      })
    }
    if (status === "merged" && typeof review?.merged_sha !== "string") {
      push(health, {
        severity: "warning",
        code: "merge-proof-missing",
        id,
        detail: `${where} is merged without review.merged_sha (legacy entry)`,
        fix: "run worktree(action=\"status\") once so reconcile records the merged commit",
      })
    }
    if (status === "done" && !(isObject(review?.audit) && review.audit.ok === true)) {
      push(health, {
        severity: "warning",
        code: "done-without-audit",
        id,
        detail: `${where} is done without a passing audit`,
        fix: "the next audit normalizes it to merged and verifies it again",
      })
    }
    if (status === "blocked" && typeof feature.blocker !== "string") {
      push(health, {
        severity: "warning",
        code: "blocked-without-reason",
        id,
        detail: `${where} is blocked with no blocker text`,
        fix: 'add "blocker": "<what is missing>"',
      })
    }
  }

  // Dependencies are validated after every id is known. Unknown ids are an
  // error everywhere (they break the project's own generator too); readiness
  // problems only matter while the dependent item still has to be scheduled.
  for (const [id, deps] of depsById) {
    const dependentActive = isActive(statusById.get(id))
    for (const dep of deps) {
      if (!ids.has(dep)) {
        push(health, {
          severity: "error",
          code: "unknown-dependency",
          id,
          detail: `feature "${id}" depends on "${dep}", which is not in the roadmap`,
          fix: `add "${dep}" to the roadmap, or remove it from depends_on`,
        })
        continue
      }
      if (!dependentActive) continue
      const depStatus = statusById.get(dep)
      if (depStatus && DEAD_DEP_STATUSES.has(depStatus)) {
        push(health, {
          severity: "error",
          code: "dead-dependency",
          id,
          detail: `feature "${id}" depends on "${dep}", whose status "${depStatus}" can never become done`,
          fix: `remove the dependency or re-plan "${dep}"`,
        })
      } else if (depStatus === "blocked") {
        push(health, {
          severity: "warning",
          code: "blocked-dependency",
          id,
          detail: `feature "${id}" depends on "${dep}", which is blocked`,
          fix: `unblock "${dep}" before the dependent item can start`,
        })
      }
    }
  }

  // A cycle only blocks scheduling when its nodes are still active.
  const activeIds = [...ids].filter((id) => isActive(statusById.get(id)))
  const activeDeps = new Map<string, string[]>()
  for (const id of activeIds) {
    activeDeps.set(id, (depsById.get(id) ?? []).filter((dep) => activeIds.includes(dep)))
  }
  for (const cycle of detectCycles(activeIds, activeDeps)) {
    push(health, {
      severity: "error",
      code: "dependency-cycle",
      detail: `dependency cycle: ${cycle.join(" -> ")}`,
      fix: "break the cycle; a roadmap cannot schedule itself",
    })
  }

  health.ok = health.errors.length === 0
  return health
}

/**
 * Read the project plan and validate what the scheduler will actually act on.
 *
 * Dependencies resolve against the merged view (a planned item may depend on a
 * `done` feature that was archived). Lifecycle and directive problems in the
 * finished archive are historical: they cannot make the conductor work the
 * wrong item, and the project's own `verify-roadmap` covers them. Only active
 * rows can block or warn a run.
 */
export function readRoadmapHealth(root: string): RoadmapHealth {
  const pair = readRoadmapPair(root)
  if (pair.error || !pair.active) {
    return {
      ok: false,
      total: 0,
      counts: {},
      errors: [
        {
          severity: "error",
          code: "roadmap-unreadable",
          detail: pair.error ?? "docs/roadmap.json is missing or unreadable",
          fix: "restore a valid docs/roadmap.json before starting or resuming a run",
        },
      ],
      warnings: [],
    }
  }
  const active = pair.active.features ?? []
  const activeIds = new Set(
    active
      .map((feature) => (typeof feature?.id === "string" ? feature.id : undefined))
      .filter((id): id is string => id !== undefined),
  )
  const health = validateRoadmap(mergeRoadmaps(pair.active, pair.finished))
  health.errors = health.errors.filter((issue) => !issue.id || activeIds.has(issue.id))
  health.warnings = health.warnings.filter((issue) => !issue.id || activeIds.has(issue.id))
  health.ok = health.errors.length === 0
  health.total = active.length
  health.counts = {}
  for (const feature of active) {
    const status = normalizeStatus(feature?.status)
    if (isKnownStatus(feature?.status) && status) health.counts[status] = (health.counts[status] ?? 0) + 1
    else health.counts.unknown = (health.counts.unknown ?? 0) + 1
  }
  return health
}

/** One dependency cycle per strongly connected component, as a readable path. */
function detectCycles(ids: string[], deps: Map<string, string[]>): string[][] {
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const cycles: string[][] = []
  const seen = new Set<string>()

  const visit = (id: string): void => {
    color.set(id, 1)
    stack.push(id)
    for (const dep of deps.get(id) ?? []) {
      if (!deps.has(dep)) continue
      const state = color.get(dep) ?? 0
      if (state === 1) {
        const start = stack.indexOf(dep)
        const cycle = [...stack.slice(start), dep]
        const key = [...new Set(cycle)].sort().join("|")
        if (!seen.has(key)) {
          seen.add(key)
          cycles.push(cycle)
        }
      } else if (state === 0) {
        visit(dep)
      }
    }
    stack.pop()
    color.set(id, 2)
  }

  for (const id of ids) if ((color.get(id) ?? 0) === 0) visit(id)
  return cycles
}

/** Human/model-readable report. Deterministic: no timestamps, no counts drift. */
export function formatRoadmapHealth(health: RoadmapHealth, options: { maxWarnings?: number } = {}): string {
  const maxWarnings = options.maxWarnings ?? 10
  const label = health.ok ? (health.warnings.length > 0 ? "ok with warnings" : "ok") : "BLOCKED"
  const parts: string[] = [`Roadmap health: ${label} — ${health.total} feature(s)`]
  if (health.total > 0) {
    const counts = Object.entries(health.counts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([status, count]) => `${status}: ${count}`)
    if (counts.length > 0) parts.push(`Statuses: ${counts.join(", ")}`)
  }
  if (health.errors.length > 0) {
    parts.push("", `Errors (fix before starting or resuming the run):`)
    for (const issue of health.errors) parts.push(`- [${issue.code}] ${issue.detail}${issue.fix ? `\n  fix: ${issue.fix}` : ""}`)
  }
  if (health.warnings.length > 0) {
    const shown = health.warnings.slice(0, maxWarnings)
    parts.push("", `Warnings (the run may continue):`)
    for (const issue of shown) parts.push(`- [${issue.code}] ${issue.detail}${issue.fix ? `\n  fix: ${issue.fix}` : ""}`)
    if (health.warnings.length > shown.length) parts.push(`- … ${health.warnings.length - shown.length} more warning(s)`)
  }
  return parts.join("\n")
}

export type { RoadmapFile }
