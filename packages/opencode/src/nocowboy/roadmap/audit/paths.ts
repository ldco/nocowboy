// Where the audit finds its verifier, its roadmap and its clock.

import { existsSync } from "node:fs"
import path from "node:path"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { readRoadmapMerged } from "@/nocowboy/roadmap/archive"

/**
 * Resolve the whole-roadmap verifier for this checkout.
 *
 * Two tiers, because the two moments have different jobs:
 * - `active` is the frequent pre-flight: verify only the plan that is about to
 *   be promoted (the verifier's `--changed` contract reads docs/roadmap.json and
 *   checks only the completed features there). It must be fast — the pre-flight
 *   runs before dispatching work, and re-checking the finished archive blocks
 *   the session for minutes.
 * - `all` is the completion audit: the full regression sweep over the active
 *   plan AND the finished archive, run when the roadmap is actually finishing.
 */
export function resolveAuditCommand(
  root: string,
  explicit?: string,
  scope: "active" | "all" = "all",
): string | undefined {
  const given = explicit?.trim()
  if (given) return given
  if (existsSync(path.join(root, "scripts", "verify-roadmap.ts"))) {
    return scope === "active"
      ? "bun run scripts/verify-roadmap.ts --changed"
      : "bun run scripts/verify-roadmap.ts --all"
  }
  for (const name of ["opencode", "nocowboy"]) {
    if (existsSync(path.join(root, "packages", name, "src", "index.ts"))) {
      return `bun run --cwd packages/${name} src/index.ts roadmap verify`
    }
  }
  return undefined
}

/**
 * The full code audit, when this checkout ships the portable CI entry point.
 *
 * Completion audit has two halves and needs both: the roadmap verifier proves the
 * planned features still work, and `audit project-audit` proves the *codebase* has not
 * grown a new confirmed finding. Without the second half a merge could regress
 * the audit while every feature's own verify directive still passes.
 */
export function resolveFullAuditCommand(root: string): string | undefined {
  if (existsSync(path.join(root, "scripts", "audit-ci.ts"))) return "bun run scripts/audit-ci.ts --full"
  return undefined
}

export function readRoadmapFile(root: string): { json: unknown; error?: string } {
  // Active + finished: the audit checks every done feature, archived or not.
  const merged = readRoadmapMerged(root)
  if (merged.error) return { json: undefined, error: merged.error }
  return { json: merged.data }
}

export function summarize(
  root: string,
): { ok: true; summary: Autopilot.RoadmapSummary } | { ok: false; error: string } {
  const roadmap = readRoadmapFile(root)
  if (roadmap.error) return { ok: false, error: `no readable docs/roadmap.json in ${root}: ${roadmap.error}` }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) return { ok: false, error: `docs/roadmap.json in ${root} has no features to audit` }
  return { ok: true, summary }
}

export function tail(text: string, lines: number): string {
  const all = text.trimEnd().split("\n")
  return all.slice(-lines).join("\n")
}

/** True when `sha` is an ancestor of the repo's HEAD (i.e. its code is in the trunk). */
export function commitInTrunk(root: string, sha: string): boolean {
  const result = Bun.spawnSync(["git", "merge-base", "--is-ancestor", sha, "HEAD"], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "ignore",
    stderr: "ignore",
  })
  return result.exitCode === 0
}

export function head(root: string): string {
  const result = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : ""
}

/**
 * Hard ceiling for one verifier run. Ten minutes, not thirty: a verifier that
 * has not reached a verdict in ten minutes is stuck (the whole active plan plus
 * archive is 321 features / 925 directives on this repo, and that run was the
 * one users watched for >4 minutes with no end in sight). A slower project can
 * raise it explicitly with NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS (max 60 min).
 */
export function auditTimeoutMs(): number {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS"])
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 60 * 60 * 1000) : 10 * 60 * 1000
}
