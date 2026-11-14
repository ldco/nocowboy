//
// nocowboy_change — backfill a feature's verify from its source ticket (ADR-025).
//
// A roadmap imported before verify derivation existed carries features with no
// `verify`: the merge gate refuses every one of them, so a run spends work it
// cannot land (PM4 2026-11-14: 8 items in flight, 2h22m, 0 merges). The importer
// now derives `verify` at import (`backlog-import.ts`), but the features already
// in the roadmap need the same derivation applied once. This module is that
// repair: a human-triggered, idempotent tool — never run by the conductor,
// because attaching proof to a planned item is the human's import decision
// (`backlog-human-import-only`).
//

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { compileVerify, deriveVerify, hasRunnableVerify, type VerifyDef } from "./verify"

export interface BackfillResult {
  /** Features that gained a runnable `verify` this call (or would, under `--dry-run`). */
  filled: Array<{ id: string; verify: VerifyDef[] }>
  /** Features left untouched, with the reason. */
  skipped: Array<{ id: string; reason: string }>
}

/** The ticket body: the `source` file when it exists, else the row's own notes. */
function ticketBody(root: string, source: string, notes: string): string | undefined {
  if (source) {
    const file = path.join(root, source)
    if (existsSync(file)) {
      try {
        return readFileSync(file, "utf-8")
      } catch {
        // The ticket may have moved; the row's notes still carry the body.
      }
    }
  }
  return notes.trim().length > 0 ? notes : undefined
}

/**
 * Fill `verify` on every feature that has none, deriving it from the feature's
 * `source` ticket (fallback: its `notes`).
 *
 * Fill-missing-only: a feature that already carries a runnable directive is
 * never overwritten, so the tool is idempotent and safe to re-run. `dryRun`
 * reports the same result and writes nothing.
 */
export function backfillVerify(root: string, opts: { dryRun?: boolean } = {}): BackfillResult {
  const empty: BackfillResult = { filled: [], skipped: [] }
  const dataPath = path.join(root, "docs", "roadmap.json")
  if (!existsSync(dataPath)) return empty
  let data: { features?: unknown[] }
  try {
    data = JSON.parse(readFileSync(dataPath, "utf-8")) as { features?: unknown[] }
  } catch {
    return empty
  }
  if (!Array.isArray(data.features)) return empty

  const filled: BackfillResult["filled"] = []
  const skipped: BackfillResult["skipped"] = []
  for (const feature of data.features) {
    if (!feature || typeof feature !== "object") continue
    const row = feature as { id?: unknown; source?: unknown; notes?: unknown; verify?: unknown }
    if (typeof row.id !== "string" || row.id.length === 0) continue
    if (hasRunnableVerify(feature)) continue
    const source = typeof row.source === "string" ? row.source : ""
    const notes = typeof row.notes === "string" ? row.notes : ""
    const body = ticketBody(root, source, notes)
    if (!body) {
      skipped.push({ id: row.id, reason: "no source ticket and no notes" })
      continue
    }
    const verify = deriveVerify(body)
    if (verify.length === 0 || !compileVerify({ id: row.id, verify }).ok) {
      skipped.push({ id: row.id, reason: "the ticket has no runnable verification line" })
      continue
    }
    filled.push({ id: row.id, verify })
    if (!opts.dryRun) row.verify = verify
  }
  if (filled.length > 0 && !opts.dryRun) {
    writeFileSync(dataPath, JSON.stringify(data, null, 2) + "\n", "utf-8")
  }
  return { filled, skipped }
}
