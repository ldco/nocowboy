#!/usr/bin/env bun
/**
 * review-verdict — record and read review verdicts in the product database.
 *
 * The reviewer is read-only, so the worker records the REJECTED findings it
 * received, and turns the verdict to `pending-review` when they are closed.
 * auto records `approved` after the reviewer's APPROVED.
 *
 * Usage:
 *   bun scripts/tools/review-verdict.ts record <feature> rejected --finding "P0 ..." --finding "P1 ..."
 *   bun scripts/tools/review-verdict.ts record <feature> pending-review
 *   bun scripts/tools/review-verdict.ts record <feature> approved
 *   bun scripts/tools/review-verdict.ts show <feature>
 *   bun scripts/tools/review-verdict.ts open
 */
import { latest, record, rejected, type Verdict } from "../../packages/opencode/src/nocowboy/review/store"

const VERDICTS: Verdict[] = ["rejected", "pending-review", "approved"]

function usage(): never {
  console.error("usage: review-verdict.ts record <feature> <rejected|pending-review|approved> [--finding <text>]...")
  console.error("       review-verdict.ts show <feature>")
  console.error("       review-verdict.ts open")
  process.exit(2)
}

const [command, feature, verdict, ...rest] = process.argv.slice(2)

if (command === "record") {
  if (!feature || !verdict || !VERDICTS.includes(verdict as Verdict)) usage()
  const findings: string[] = []
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--finding" && rest[i + 1] !== undefined) {
      findings.push(rest[i + 1]!)
      i++
    }
  }
  const saved = record({ feature, verdict: verdict as Verdict, findings })
  console.log(`review-verdict: ${saved.feature} = ${saved.verdict} (${saved.findings.length} finding(s))`)
} else if (command === "show") {
  if (!feature) usage()
  const record_ = latest(feature)
  if (!record_) {
    console.log(`review-verdict: no verdict for ${feature}`)
    process.exit(0)
  }
  console.log(JSON.stringify(record_, null, 2))
  process.exit(record_.verdict === "rejected" ? 1 : 0)
} else if (command === "open") {
  const rows = rejected()
  if (rows.length === 0) {
    console.log("review-verdict: no open rejections")
    process.exit(0)
  }
  for (const row of rows) {
    console.log(`${row.feature}: REJECTED`)
    for (const finding of row.findings) console.log(`  - ${finding}`)
  }
  process.exit(1)
} else {
  usage()
}
