/**
 * Durable record of a merge the stack verifier refused.
 *
 * A verify failure is not a review failure: the reviewer approved the tree, the
 * merge queue verified the whole rebase stack, and the item's own `verify`
 * directives failed, so nothing was merged. The only trace was a `verify-failed`
 * merge event, which lives for exactly one turn, while the roadmap row stayed
 * `in_review`. A restarted process therefore read the item as "with the
 * reviewer" and dispatched another reviewer on an already-approved item
 * (PM4 `ui-02`, 2026-11-15): the slot was held forever and the item never moved.
 *
 * The record below is that durable fact. `ItemPipeline` turns it into "this item
 * needs its worker again", and the preflight names that worker after a restart.
 * It is overwritten by the next failure of the same item and never deleted: the
 * pipeline consumes each record once by its `at`, exactly like a verdict.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

export interface MergeFailure {
  id: string
  /** ISO timestamp of the drain that refused the merge: the consume key. */
  at: string
  /** Only the deterministic stack verifier records a failure today. */
  reason: "verify"
  /** The verifier's own `FAIL <id>` block — proof and fix brief in one text. */
  report: string
  /** The verifier output, capped; a state file is not a log. */
  output: string
}

/** What the merge queue knows about an item it isolated. */
export interface MergeFailureInput {
  id: string
  report: string
  output: string
}

const STATE_DIR = path.join(".nocowboy", "worktrees", ".sessions")
/** Enough context to fix, far below a log: this state is read on every resume. */
const MAX_OUTPUT = 8_000

/** The same sanitizer the pipeline state uses: an id is also a file name. */
function safeItem(item: string): string {
  return item.replace(/[^A-Za-z0-9._-]/g, "_")
}

export function mergeFailurePath(root: string, id: string): string {
  return path.join(root, STATE_DIR, `${safeItem(id)}.merge-failed.json`)
}

/**
 * Record every item the stack verifier isolated in this drain.
 *
 * Atomic per file: a crash leaves the previous record or none, never half a
 * record. Best effort like the pipeline state — a derived fact, not the plan.
 */
export function recordMergeFailures(root: string, failures: readonly MergeFailureInput[], at: string): string[] {
  const recorded: string[] = []
  for (const failure of failures) {
    const record: MergeFailure = {
      id: failure.id,
      at,
      reason: "verify",
      report: failure.report,
      output: failure.output.slice(0, MAX_OUTPUT),
    }
    try {
      const file = mergeFailurePath(root, failure.id)
      mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, `${JSON.stringify(record)}\n`, "utf8")
      renameSync(tmp, file)
      recorded.push(failure.id)
    } catch {
      // Best effort: the merge event still names the failure in this turn.
    }
  }
  return recorded
}

/** The recorded failure of one item, or undefined when it never failed. */
export function readMergeFailure(root: string, id: string): MergeFailure | undefined {
  try {
    const parsed = JSON.parse(readFileSync(mergeFailurePath(root, id), "utf8")) as Record<string, unknown>
    if (typeof parsed.id !== "string" || parsed.id !== id) return undefined
    if (typeof parsed.at !== "string" || parsed.report === undefined || typeof parsed.report !== "string") return undefined
    if (parsed.reason !== "verify") return undefined
    return {
      id: parsed.id,
      at: parsed.at,
      reason: "verify",
      report: parsed.report,
      output: typeof parsed.output === "string" ? parsed.output : "",
    }
  } catch {
    return undefined
  }
}

