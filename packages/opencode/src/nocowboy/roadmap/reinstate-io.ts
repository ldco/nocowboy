// The I/O half of `roadmap reinstate-promoted`: read the roadmap pair, write the
// planned split under the trunk lock. Plan-only code lives in `reinstate.ts`.

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { LockTimeout } from "@/nocowboy/workspace/file-lock"
import { withTrunkLockSync } from "./trunk-lock"
import {
  ACTIVE_ROADMAP_PATH,
  FINISHED_ROADMAP_PATH,
  type RoadmapFile,
  write,
} from "./archive"
import type { ReinstatePlan } from "./reinstate"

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
