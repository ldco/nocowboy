/**
 * Reading `docs/roadmap.json` for the backlog import.
 *
 * Absent, unparsable and shapeless all end the import with a readable message and
 * no write. Kept apart from `backlog-import.ts` so the importer orchestrates
 * instead of carrying three early-return branches of its own.
 */

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

export type LoadedRoadmap = { ok: true; data: unknown } | { ok: false; message: string }

export function loadRoadmapForImport(root: string): LoadedRoadmap {
  const dataPath = path.join(root, "docs", "roadmap.json")
  if (!existsSync(dataPath)) {
    return { ok: false, message: `docs/roadmap.json not found at ${dataPath}. Run \`nocowboy roadmap init\` first.` }
  }
  let data: unknown
  try {
    data = JSON.parse(readFileSync(dataPath, "utf-8"))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `docs/roadmap.json is not valid JSON: ${reason}` }
  }
  const features = data && typeof data === "object" ? (data as { features?: unknown }).features : undefined
  if (!Array.isArray(features)) return { ok: false, message: "docs/roadmap.json has no features array." }
  return { ok: true, data }
}
