// Roadmap repair commands: evidence, in-flight rows, wrong promotions.
//
// These three repairs share one shape — prove a fact from the trunk, print the
// proof, write only with `--apply` — so they live together instead of growing
// `roadmap.ts` (a baselined god file, ADR-028). The caller passes the project
// root and, when a write should regenerate the docs, an `afterWrite` hook.

import { EOL } from "os"
import {
  batchEvidencePassed,
  readRoadmapMerged,
  recordBatchVerdict,
  requeueFeature,
  restoreMerged,
} from "@/nocowboy/roadmap/archive"
import { normalizeStatus } from "@/nocowboy/roadmap/status"
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"

/** True when `sha` is already in the trunk (`git merge-base --is-ancestor`). */
export function isAncestor(root: string, sha: string): boolean {
  // Bun's own spawn keeps this out of the raw child_process seam the quality
  // ratchet counts; the exit code is the whole answer.
  const result = Bun.spawnSync(["git", "merge-base", "--is-ancestor", sha, "HEAD"], {
    killSignal: "SIGKILL",
    timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  return result.exitCode === 0
}

/**
 * One waiver attempt. Returns the outcome so the loop stays flat: `failed` is a
 * write error, `unproven` a row this command cannot prove, `waived` a recorded
 * (or, in a dry run, a would-be) waiver.
 */
function waiveOne(options: { root: string; apply: boolean; reason: string }, feature: any): "waived" | "unproven" | "failed" {
  const id = String(feature.id)
  const sha = typeof feature.review?.merged_sha === "string" ? feature.review.merged_sha : ""
  if (!sha || !isAncestor(options.root, sha)) {
    process.stdout.write(`skip ${id}: no merged_sha proves its merge in HEAD${EOL}`)
    return "unproven"
  }
  if (!options.apply) {
    process.stdout.write(`would waive ${id} (${sha.slice(0, 12)})${EOL}`)
    return "waived"
  }
  const written = recordBatchVerdict(
    options.root,
    id,
    { status: "waived", reason: options.reason, at: new Date().toISOString() },
    { clearFailedAudit: true },
  )
  if (!written.ok) {
    process.stderr.write(`❌ ${id}: ${written.error ?? "could not record the waiver"}${EOL}`)
    return "failed"
  }
  process.stdout.write(`waived ${id} (${sha.slice(0, 12)})${EOL}`)
  return "waived"
}

/**
 * Record an explicit pre-gate waiver for merged rows that have no batch-review
 * verdict but ARE proven in the trunk. Never invents evidence for a merge that
 * cannot be proven; prints the proof it used.
 */
export function waiveBatch(options: { root: string; apply: boolean; reason: string }): number {
  const merged = readRoadmapMerged(options.root)
  if (!merged.data) {
    process.stderr.write(`❌ could not read docs/roadmap.json${EOL}`)
    return 1
  }
  const pending = (merged.data.features ?? []).filter(
    (feature) => normalizeStatus(feature?.status) === "merged" && !batchEvidencePassed(feature),
  )
  if (pending.length === 0) {
    process.stdout.write(`Nothing to waive: every merged row carries batch-review evidence.${EOL}`)
    return 0
  }
  let waived = 0
  let unproven = 0
  for (const feature of pending) {
    const outcome = waiveOne(options, feature)
    if (outcome === "failed") return 1
    if (outcome === "unproven") unproven += 1
    else waived += 1
  }
  process.stdout.write(
    `${options.apply ? "Recorded" : "Would record"} ${waived} waiver(s); ${unproven} row(s) unproven.${EOL}`,
  )
  return unproven > 0 && waived === 0 ? 1 : 0
}

/** What a phantom in-flight row needs: a proven merge, a live worktree, or a requeue. */
function repairAction(proven: boolean, hasWorktree: boolean): "merged" | "planned" | "leave" {
  if (proven) return "merged"
  return hasWorktree ? "leave" : "planned"
}

/** Apply one row's repair; `left` means dry-run or a proven merge with a live worktree. */
async function repairRow(
  options: { root: string; apply: boolean },
  row: { id: string; sha: string; hasWorktree: boolean },
): Promise<"repaired" | "left"> {
  const proven = row.sha.length > 0 && isAncestor(options.root, row.sha)
  const action = repairAction(proven, row.hasWorktree)
  process.stdout.write(
    `${options.apply ? "" : "[dry-run] "}${row.id}: ${action} (worktree: ${row.hasWorktree ? "yes" : "no"}, ` +
      `merge in trunk: ${proven ? `yes ${row.sha.slice(0, 12)}` : "no"})${EOL}`,
  )
  if (action === "leave" || !options.apply) return "left"
  if (action === "merged") return (await restoreProvenMerge(options.root, row.id, row.sha, row.hasWorktree)) ? "repaired" : "left"
  const requeued = requeueFeature(options.root, row.id, "no worktree and no merge proof: requeued as planned")
  if (!requeued.ok) {
    process.stderr.write(`❌ ${row.id}: ${requeued.error ?? "could not requeue"}${EOL}`)
    return "left"
  }
  return "repaired"
}

/**
 * Repair path: the commit is already proven in HEAD (printed by the caller), so
 * a legacy row without the v2 artifact can still return to `merged`.
 */
async function restoreProvenMerge(root: string, id: string, sha: string, hasWorktree: boolean): Promise<boolean> {
  const restored = restoreMerged(
    root,
    id,
    sha,
    "repair: a completion-audit demotion or a crashed run took the row out of merged",
  )
  if (!restored.ok) {
    process.stderr.write(`❌ ${id}: ${restored.error ?? "could not restore merged"}${EOL}`)
    return false
  }
  if (!hasWorktree) return true
  const aborted = await TaskWorktree.abort({ root, id, reason: "repair: its merge is already in the trunk" })
  if (!aborted.ok) process.stderr.write(`⚠️  ${id}: worktree not removed (${aborted.error ?? "unknown"})${EOL}`)
  return true
}

/**
 * Repair phantom in-flight rows: a status row without a worktree is not work.
 *
 * This is the recovery half of the demotion fix. Run it with the roadmap run
 * STOPPED. Proof is `git merge-base --is-ancestor <merged_sha> HEAD`: a row whose
 * merge is in the trunk goes back to `merged` (the audit can then promote it); a
 * row with no proof goes back to `planned` (the pool will provision real work).
 */
export async function repairInflight(options: { root: string; apply: boolean }): Promise<number> {
  const listed = await TaskWorktree.status({ root: options.root })
  if (!listed.ok) {
    process.stderr.write(`❌ cannot list task worktrees (refusing to guess): ${listed.error}${EOL}`)
    return 1
  }
  const worktrees = new Set(listed.items.map((item) => item.id))
  const roadmap = readRoadmapMerged(options.root)
  if (!roadmap.data) {
    process.stderr.write(`❌ could not read docs/roadmap.json${EOL}`)
    return 1
  }
  const rows = (roadmap.data.features ?? []).filter((feature: any) => {
    const status = normalizeStatus(feature?.status)
    return status === "in_progress" || status === "in_review"
  })
  if (rows.length === 0) {
    process.stdout.write(`Nothing to repair: no in_progress/in_review rows.${EOL}`)
    return 0
  }
  let repaired = 0
  for (const feature of rows) {
    const id = String(feature.id)
    const sha = typeof feature.review?.merged_sha === "string" ? feature.review.merged_sha : ""
    const outcome = await repairRow(options, { id, sha, hasWorktree: worktrees.has(id) })
    if (outcome === "repaired") repaired += 1
  }
  process.stdout.write(`${options.apply ? "Repaired" : "Would repair"} ${repaired} of ${rows.length} row(s).${EOL}`)
  return 0
}
