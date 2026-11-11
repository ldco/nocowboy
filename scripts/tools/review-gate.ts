#!/usr/bin/env bun
/**
 * review-gate — block a commit while any review verdict is REJECTED.
 *
 * State lives in the product database (review_verdict), not in a JSON file:
 * `.nocowboy/` is gitignored, so a file was a second, invisible source of truth
 * next to SQLite. The reviewer is read-only; the worker records the REJECTED
 * findings with `review-verdict.ts record <feature> rejected --finding ...`,
 * sets `pending-review` when they are closed, and auto records `approved`.
 *
 * Fail-open rules: no database (fresh checkout, CI) or a read error means there
 * is no recorded verdict to enforce — the gate passes. A REJECTED row fails.
 *
 * Usage:
 *   bun scripts/tools/review-gate.ts --check
 */
import { verdictBlockers } from "../../packages/opencode/src/nocowboy/review/gate"
import { rejected } from "../../packages/opencode/src/nocowboy/review/store"

if (import.meta.main) {
  if (!process.argv.includes("--check")) {
    console.error("usage: review-gate.ts --check")
    process.exit(2)
  }
  let rows: { feature: string; findings: string[] }[] = []
  try {
    rows = rejected()
  } catch (error) {
    // Cannot read the database: nothing recorded to enforce. Say so, pass.
    console.error(`review-gate: cannot read verdicts (${error instanceof Error ? error.message : error}); passing`)
    process.exit(0)
  }
  const blockers = verdictBlockers(rows)
  if (blockers.length > 0) {
    console.error("review-gate: commit blocked by open REJECTED verdict(s):")
    for (const blocker of blockers) console.error(blocker)
    process.exit(1)
  }
  console.log("review-gate: OK")
}
