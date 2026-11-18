// Persisting an audit verdict: the metadata commit, merge proofs and task sync.

import { existsSync } from "node:fs"
import path from "node:path"
import type { ReviewAudit } from "@/nocowboy/roadmap/archive"
import { depsOf } from "@/nocowboy/roadmap/audit-scope"
import { regenerateRoadmapDocs } from "@/nocowboy/roadmap/docs-regen"
import { verifyMergeArtifact } from "@/nocowboy/roadmap/merge-artifact"
import { commitInTrunk } from "./paths"

/** Metadata files that exist only in some checkouts, with the path git must add. */
const OPTIONAL_METADATA = [
  ["docs/roadmap-finished.json", "docs/roadmap-finished.json"],
  ["docs/ROADMAP.md", "docs/ROADMAP.md"],
  ["docs/CHANGELOG.md", "docs/CHANGELOG.md"],
  ["docs/BACKLOG.md", "docs/BACKLOG.md"],
  ["docs/backlog", "docs/backlog"],
] as const

/** Every roadmap metadata path this checkout actually has. */
function metadataPaths(root: string): string[] {
  const present = OPTIONAL_METADATA.filter(([rel]) => existsSync(path.join(root, rel))).map(([, add]) => add)
  return ["docs/roadmap.json", ...present]
}

/**
 * Commit only the roadmap metadata an audit touched, so a passing audit leaves
 * the trunk clean instead of relying on the next stage's finish to pick it up.
 * A non-git checkout is not an error: the files were still updated on disk.
 */
export function commitReviewMetadata(
  root: string,
  message: string,
): { ok: boolean; committed: boolean; error?: string; warning?: string } {
  const inside = Bun.spawnSync(["git", "rev-parse", "--is-inside-work-tree"], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (inside.exitCode !== 0) return { ok: true, committed: false }
  // The views are generated from the JSON we just wrote; regenerate them into
  // the same commit instead of leaving ROADMAP.md/CHANGELOG.md stale.
  const regen = regenerateRoadmapDocs(root)
  const warning = regen.ok ? undefined : `docs regeneration failed: ${regen.error ?? "unknown error"}`
  const paths = metadataPaths(root)
  const add = Bun.spawnSync(["git", "add", "--", ...paths], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (add.exitCode !== 0) {
    return { ok: false, committed: false, error: new TextDecoder().decode(add.stderr).trim() || "git add failed" }
  }
  const staged = Bun.spawnSync(["git", "diff", "--cached", "--quiet"], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (staged.exitCode === 0) return { ok: true, committed: false, ...(warning ? { warning } : {}) }
  const commit = Bun.spawnSync(["git", "commit", "--no-verify", "-m", message], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (commit.exitCode !== 0) {
    return {
      ok: false,
      committed: false,
      error: new TextDecoder().decode(commit.stderr).trim() || "git commit failed",
    }
  }
  return { ok: true, committed: true, ...(warning ? { warning } : {}) }
}

export interface MergeProofCheck {
  /** merge sha is not an ancestor of the audited HEAD */
  unproven: string[]
  /** the commit is in the trunk, but no merge-audit artifact certifies it */
  missingArtifact: string[]
  /** items merged with execution isolation disabled by a human waiver */
  waivers: string[]
}

/**
 * The merge SHA recorded by `finish`/`reconcile` is the only durable proof that
 * the item's commit is in this trunk (the task branch is deleted after the
 * merge). A merged row whose proof is not an ancestor of HEAD is a false merge:
 * a passing verifier must not promote it to done. Shared by the full completion
 * sweep and the scoped completion audit, so both gates stay identical.
 */
export function checkMergeProofs(root: string, features: any[]): MergeProofCheck {
  const unproven: string[] = []
  const missingArtifact: string[] = []
  const waivers: string[] = []
  for (const feature of features) {
    const id = feature?.id
    const sha = feature?.review?.merged_sha
    if (typeof id !== "string" || typeof sha !== "string" || sha.length === 0) continue
    if (!commitInTrunk(root, sha)) {
      unproven.push(id)
      continue
    }
    // The commit is in HEAD, but the writer's contract is an artifact: a row
    // without one was not produced by a real finish. Completion audit must not promote
    // it, even if a hand edit managed to write a plausible merged_sha.
    const proof = verifyMergeArtifact(root, id, { mode: "history", mergedSha: sha })
    if (!proof.ok) {
      missingArtifact.push(id)
      continue
    }
    // A human waiver disables execution isolation. It is legal, but completion-audit
    // must report it: an invisible waiver is why the sandbox silently rotted.
    if (proof.artifact.version !== 1 && proof.artifact.sandbox?.mode === "off") {
      const waiver = proof.artifact.sandbox.waiver
      waivers.push(`${id}${waiver ? ` (owner: ${waiver.owner}, expires: ${waiver.expires})` : ""}`)
    }
  }
  return { unproven, missingArtifact, waivers }
}

/** How many features one completion wave may process (0/undefined = unlimited). */
export function auditWaveFeatureLimit(): number | undefined {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES"])
  return Number.isInteger(raw) && raw > 0 ? raw : undefined
}

/** How often a wave archives and commits its durable progress. */
export function auditCheckpointFeatures(): number {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_CHECKPOINT_FEATURES"])
  return Number.isInteger(raw) && raw > 0 ? raw : 8
}

/**
 * Dependency-first order within the scope. A wave settles one feature at a
 * time, so a dependent must never be verified before the prerequisite whose
 * merge changed the surface under it. A cycle is not an error here: the audit
 * scope is already the safety boundary, so a cyclic edge is simply not
 * re-ordered (the roadmap validator reports cycles).
 */
export function orderByDependencies(ids: readonly string[], byId: ReadonlyMap<string, any>): string[] {
  const wanted = new Set(ids)
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (id: string, stack: Set<string>) => {
    if (seen.has(id) || stack.has(id)) return
    stack.add(id)
    for (const dep of depsOf(byId.get(id))) {
      if (wanted.has(dep)) visit(dep, stack)
    }
    stack.delete(id)
    if (seen.has(id)) return
    seen.add(id)
    out.push(id)
  }
  for (const id of ids) visit(id, new Set())
  return out
}

/** The per-feature verdict a wave records for one settled row. */
export function waveVerdict(input: {
  ok: boolean
  at: string
  head: string
  id: string
  reason?: string
}): ReviewAudit {
  return {
    ok: input.ok,
    at: input.at,
    ...(input.head ? { head: input.head } : {}),
    command: "completion verify (1 feature)",
    mode: "completion",
    scope: {
      features: [input.id],
      mergedSinceLast: [input.id],
      dependents: [],
      reason: `completion audit wave: feature ${input.id}`,
    },
    ...(input.ok || !input.reason ? {} : { error: input.reason }),
  }
}
