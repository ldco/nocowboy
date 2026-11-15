// Return wrongly promoted rows to "Awaiting completion audit".
//
// A completion audit that ran mid-plan wrote `done` and archived the rows
// (PM4, 2026-11-14: 39 rows with 18 startable). The first repair was a hand
// edit of two JSON files; ADR-023 D5 says a repair is a command with proof, so
// this module is the deterministic, idempotent half of `roadmap
// reinstate-promoted`.
//
// The plan is pure: the caller supplies `inHead`, which the CLI answers with
// `git merge-base --is-ancestor <sha> HEAD`. A row is restored only when it
// carries a PASSING audit verdict and a merge commit that is provably in the
// trunk — the same two facts that made its promotion legal in the first place.

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { LockTimeout } from "@/nocowboy/workspace/file-lock"
import { withTrunkLockSync } from "./trunk-lock"
import { normalizeStatus } from "./status"
import {
  ACTIVE_ROADMAP_PATH,
  FINISHED_ROADMAP_PATH,
  type RoadmapFeature,
  type RoadmapFile,
  write,
} from "./archive"

export interface ReinstateCandidate {
  id: string
  /** The commit that proves the merge is in the trunk. */
  mergedSha: string
}

export interface ReinstateSkip {
  id: string
  reason: string
}

export interface ReinstatePlan {
  /** Rows to move back into `docs/roadmap.json` as `merged`. */
  restore: ReinstateCandidate[]
  /** Rows that stay archived, with the exact reason. */
  skipped: ReinstateSkip[]
  /** The active file after the move (unchanged when `restore` is empty). */
  active: RoadmapFile
  /** The archive after the move, or undefined when no archive exists. */
  finished?: RoadmapFile
}

function reviewOf(feature: RoadmapFeature): { audit?: { ok?: unknown }; merged_sha?: unknown } | undefined {
  const review = (feature as { review?: unknown }).review
  return review && typeof review === "object" ? (review as { audit?: { ok?: unknown }; merged_sha?: unknown }) : undefined
}

function mergedShaOf(feature: RoadmapFeature): string {
  const sha = reviewOf(feature)?.merged_sha
  return typeof sha === "string" ? sha.trim() : ""
}

/**
 * Which archived rows a mid-plan promotion wrongly completed.
 *
 * A legacy `done` row that predates the review trail has no passing verdict and
 * is therefore never restored: there is nothing that proves it was promoted by
 * a completion run rather than finished for real.
 */
export function planReinstate(input: {
  active: RoadmapFile
  finished?: RoadmapFile
  /** Trunk ancestry probe; the CLI passes `git merge-base --is-ancestor`. */
  inHead: (sha: string) => boolean
}): ReinstatePlan {
  const activeFeatures = [...(input.active.features ?? [])]
  const activeIds = new Set(activeFeatures.map((feature) => feature.id))
  const restore: ReinstateCandidate[] = []
  const skipped: ReinstateSkip[] = []
  const keep: RoadmapFeature[] = []

  for (const feature of input.finished?.features ?? []) {
    const id = typeof feature?.id === "string" ? feature.id : ""
    if (!id) continue
    if (normalizeStatus(feature.status) !== "done") {
      keep.push(feature)
      continue
    }
    if (activeIds.has(id)) {
      skipped.push({ id, reason: "already in the active roadmap" })
      keep.push(feature)
      continue
    }
    const review = reviewOf(feature)
    if (review?.audit?.ok !== true) {
      skipped.push({ id, reason: "no passing audit verdict — it was not promoted by a completion run" })
      keep.push(feature)
      continue
    }
    const sha = mergedShaOf(feature)
    if (!sha) {
      skipped.push({ id, reason: "no merged_sha — the merge cannot be proven" })
      keep.push(feature)
      continue
    }
    if (!input.inHead(sha)) {
      skipped.push({ id, reason: `merged_sha ${sha.slice(0, 12)} is not in HEAD` })
      keep.push(feature)
      continue
    }
    // The review block is preserved verbatim: it is the evidence that the code
    // is in the trunk, and the next completion audit decides the promotion.
    activeFeatures.push({ ...feature, status: "merged" })
    restore.push({ id, mergedSha: sha })
  }

  if (restore.length === 0) return { restore, skipped, active: input.active, ...(input.finished ? { finished: input.finished } : {}) }
  return {
    restore,
    skipped,
    active: { ...input.active, features: activeFeatures },
    ...(input.finished ? { finished: { ...input.finished, features: keep } } : {}),
  }
}

/** Read the roadmap pair, or the reason the active file cannot be read. */
export function readReinstateInput(root: string): { active?: RoadmapFile; finished?: RoadmapFile; error?: string } {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { error: `${ACTIVE_ROADMAP_PATH} not found` }
  try {
    const active = JSON.parse(readFileSync(activePath, "utf-8")) as RoadmapFile
    const finishedPath = path.join(root, FINISHED_ROADMAP_PATH)
    const finished = existsSync(finishedPath)
      ? (JSON.parse(readFileSync(finishedPath, "utf-8")) as RoadmapFile)
      : undefined
    return { active, ...(finished ? { finished } : {}) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** Write the planned split. The trunk lock keeps it one transaction. */
export function applyReinstate(input: { root: string; plan: ReinstatePlan }): { ok: boolean; error?: string } {
  if (input.plan.restore.length === 0) return { ok: true }
  try {
    return withTrunkLockSync(input.root, () => {
      write(path.join(input.root, ACTIVE_ROADMAP_PATH), input.plan.active)
      if (input.plan.finished) write(path.join(input.root, FINISHED_ROADMAP_PATH), input.plan.finished)
      return { ok: true }
    })
  } catch (error) {
    if (error instanceof LockTimeout) {
      return {
        ok: false,
        error:
          `trunk is busy (${error.owner ? `held by pid ${error.owner.pid}` : "held by another process"}); ` +
          "stop the roadmap run and retry",
      }
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
