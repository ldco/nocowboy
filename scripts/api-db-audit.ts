#!/usr/bin/env bun
/**
 * api-db-audit.ts — run the API and database audit domains and print their
 * report sections.
 *
 * Exit code is 1 when a rule proven free of false positives on its clean
 * fixture produced a finding. Every other finding is reported without gating,
 * matching the domain policy: blocking requires zero known false positives.
 */

import { resolve } from "node:path"
import { renderApiSection, runApiAudit } from "../packages/opencode/src/nocowboy/audit/contract/api"
import { renderDatabaseSection, runDatabaseAudit } from "../packages/opencode/src/nocowboy/audit/rules/database"

const root = resolve(process.argv[2] ?? resolve(import.meta.dir, ".."))
const api = runApiAudit(root)
const db = runDatabaseAudit(root)

console.log([...renderApiSection(api), "", ...renderDatabaseSection(db)].join("\n"))

const blocking = new Set([...(api.blocking ?? []), ...(db.blocking ?? [])])
const blockers = [...api.findings, ...db.findings].filter((finding) => blocking.has(finding.ruleId))
if (blockers.length > 0) {
  console.error(`\nblocking: ${blockers.length} finding(s) from FP=0-proven rules`)
  for (const finding of blockers) console.error(`  ${finding.path}:${finding.line} ${finding.ruleId}`)
  process.exitCode = 1
}
