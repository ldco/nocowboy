//
// nocowboy_change — keep the roadmap's proof graph attached to moved files.
//
// Incident 2026-11-06: the DS-17 migration moved 107 components, but
// `docs/roadmap.json` is trunk-owned, so the stage worktree could not update the
// `verify` paths that older features use to prove themselves. After the merge,
// completion-audit found 20 previously-done features "broken", re-opened them from the
// finished archive, and the run spent hours repairing paths that were never the
// features' fault. A code move must move its proofs in the same merge.
//
// `finish` therefore applies the stage's rename map to the trunk roadmap before
// it records the merge. The rewrite is deliberately narrow: only `path` fields
// and `cmd` strings that contain a renamed path, only exact old paths, and only
// paths the stage actually renamed.
//
import fs from "node:fs"
import path from "node:path"

export interface VerifyDriftResult {
  ok: boolean
  error?: string
  /** Number of verify entries whose path/command was rewritten. */
  updated: number
  /** Feature ids whose verify changed. */
  changed: string[]
}

/** Parse `git diff --name-status` output into old -> new paths for renames. */
export function parseRenameMap(nameStatus: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of nameStatus.split("\n")) {
    const parts = line.trim().split("\t")
    if (parts.length < 3) continue
    if (!/^R\d*$/.test(parts[0] ?? "")) continue
    const from = parts[1]
    const to = parts[2]
    if (from && to) map.set(from, to)
  }
  return map
}

function normalize(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

/** The rewritten spelling of a verify path, or undefined when it did not move. */
export function rewriteVerifyPath(value: string, renames: Map<string, string>): string | undefined {
  const next = renames.get(normalize(value))
  if (!next) return undefined
  return value.startsWith("./") ? `./${next}` : next
}

/**
 * Rewrite every roadmap verify entry that points at a path the stage renamed.
 * Writes the file only when something changed. Never throws.
 */
export function rewriteRoadmapFile(file: string, renames: Map<string, string>): VerifyDriftResult {
  if (renames.size === 0) return { ok: true, updated: 0, changed: [] }
  let data: unknown
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    return { ok: false, error: `cannot read ${file}: ${String(error)}`, updated: 0, changed: [] }
  }
  const roadmap = data as { features?: unknown }
  if (!Array.isArray(roadmap.features)) {
    return { ok: false, error: `${file} has no features array`, updated: 0, changed: [] }
  }

  let updated = 0
  const changed = new Set<string>()
  for (const feature of roadmap.features) {
    if (!feature || typeof feature !== "object") continue
    const row = feature as { id?: unknown; verify?: unknown }
    if (!Array.isArray(row.verify)) continue
    const id = typeof row.id === "string" ? row.id : undefined
    for (const entry of row.verify) {
      if (!entry || typeof entry !== "object") continue
      const item = entry as { type?: unknown; path?: unknown; command?: unknown }
      if (typeof item.path === "string") {
        const next = rewriteVerifyPath(item.path, renames)
        if (next) {
          item.path = next
          updated++
          if (id) changed.add(id)
        }
      }
      if (item.type === "cmd" && typeof item.command === "string") {
        let command = item.command
        let hit = false
        for (const [from, to] of renames) {
          if (!command.includes(from)) continue
          command = command.split(from).join(to)
          hit = true
        }
        if (hit) {
          item.command = command
          updated++
          if (id) changed.add(id)
        }
      }
    }
  }

  if (updated === 0) return { ok: true, updated: 0, changed: [] }
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8")
  } catch (error) {
    return { ok: false, error: `cannot write ${file}: ${String(error)}`, updated: 0, changed: [] }
  }
  return { ok: true, updated, changed: [...changed] }
}

/**
 * Rewrite both roadmaps: the active plan and the finished archive. Completion audit
 * verifies archived done features too, so a move must update their proofs as
 * well as the live plan's.
 */
export function rewriteRoadmapVerify(root: string, renames: Map<string, string>): VerifyDriftResult {
  if (renames.size === 0) return { ok: true, updated: 0, changed: [] }
  const activePath = path.join(root, "docs", "roadmap.json")
  const won = rewriteRoadmapFile(activePath, renames)
  if (!won.ok) return won
  const updated = won.updated
  const changed = new Set(won.changed)

  const finishedPath = path.join(root, "docs", "roadmap-finished.json")
  if (fs.existsSync(finishedPath)) {
    const lost = rewriteRoadmapFile(finishedPath, renames)
    if (!lost.ok) return lost
    for (const id of lost.changed) changed.add(id)
    return { ok: true, updated: updated + lost.updated, changed: [...changed] }
  }
  return { ok: true, updated, changed: [...changed] }
}
