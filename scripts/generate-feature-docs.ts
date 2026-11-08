#!/usr/bin/env bun
/**
 * Generate `docs/features/<id>.md` for every done feature.
 *
 * Two modes per feature:
 *
 *   - a complete merge proof (`docs/attestations/merge-audits/<id>.json`, v2)
 *     exists → the page is built FROM THE PROOF: summary, changed files and
 *     diffstat, verify commands with exit codes, AC evidence, the reviewer's
 *     verdict, risks, rollback and explicit unchecked zones, plus a JSON
 *     sidecar. Identical proof + date produce identical bytes.
 *   - no usable proof → the legacy page is regenerated from the roadmap row,
 *     but the "File existence: not tracked" placeholder is gone.
 *
 * In both cases the report is registered as `verify: file
 * docs/features/<id>.md`, so audit #2 fails when the file is missing or empty.
 * A hand-written ticket (long, not generated) is never overwritten.
 *
 * Usage:
 *   bun run scripts/generate-feature-docs.ts
 *   bun run scripts/generate-feature-docs.ts --date 2026-11-08
 *   bun run scripts/generate-feature-docs.ts --feature harness-merge-proof
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs"
import { dirname, join } from "node:path"
import { loadRoadmapPair } from "./lib/roadmap-types"
import { ensureReportVerify, reportRelativePath, writeFeatureReports } from "../packages/opencode/src/nocowboy/roadmap/evidence-report"

const ROOT = join(import.meta.dir, "..")
const FEATURES_DIR = join(ROOT, "docs", "features")
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Marker of a page this generator owns (old and new wording). */
const GENERATED_MARKERS = ["> Generated from docs/roadmap.json", "> Generated after DONE"]

export interface GenerateFeatureDocsOptions {
  root: string
  /** Deterministic report date; omitted means the proven commit's date. */
  date?: string
  /** Restrict the run to one feature id. */
  only?: string
  /** Write the roadmap files back when a verify directive was added. */
  updateRoadmap?: boolean
}

export interface GenerateFeatureDocsResult {
  /** Repo-relative reports built from a merge proof. */
  reports: string[]
  /** Subset of `reports` built from a v1/partial proof; each page is marked INCOMPLETE. */
  incomplete: string[]
  /** Repo-relative legacy pages regenerated from the roadmap row. */
  legacy: string[]
  /** Repo-relative hand-written pages left untouched. */
  skipped: string[]
  /** Features that gained the `type: file` report directive. */
  verifyAdded: string[]
  /** Features whose proof cannot back a report, with the honest reason. */
  unsupported: Array<{ id: string; reason: string }>
}

interface LegacyFeature {
  id: string
  title?: string
  status?: string
  notes?: string
  changelog?: string
  verify?: Array<{ type?: string; path?: string; pattern?: string; command?: string }>
}

function directiveLabel(directive: NonNullable<LegacyFeature["verify"]>[number]): string {
  switch (directive.type) {
    case "file":
      return `file \`${directive.path ?? ""}\``
    case "grep":
      return `grep \`${directive.path ?? ""}\` for \`${directive.pattern ?? ""}\``
    case "test":
      return `test \`${directive.path ?? ""}\``
    case "typecheck":
      return "typecheck"
    case "cmd":
      return `cmd \`${directive.command ?? directive.path ?? ""}\``
    case "agent":
    case "overseer":
    case "reviewer":
      return `${directive.type} attestation`
    default:
      return directive.type ?? "unknown"
  }
}

/**
 * The fallback page. It keeps the old shape (description + key files) but never
 * claims a verification that was not recorded.
 */
export function renderLegacyFeatureDoc(feature: LegacyFeature): string {
  const own = reportRelativePath(feature.id)
  const files = (feature.verify ?? [])
    .filter((directive) => directive.type === "file" || directive.type === "grep")
    .map((directive) => directive.path ?? directive.pattern)
    .filter((value): value is string => typeof value === "string" && value.length > 0 && value !== own)
  const directives = (feature.verify ?? []).map(directiveLabel)
  const description = feature.notes || feature.changelog
  const lines = [
    `# ${feature.title ?? feature.id}`,
    "",
    "> Generated from docs/roadmap.json — no complete merge proof is recorded for this item.",
    "",
    "## Description",
    "",
    description && description.trim() ? description.trim() : "The roadmap row carries no description for this item.",
    "",
    "## Key files",
    "",
    files.length > 0 ? files.map((file) => `- \`${file}\``).join("\n") : "- The roadmap row names no file.",
    "",
    "## Verification",
    "",
    directives.length > 0
      ? directives.map((label) => `- \`${label}\``).join("\n")
      : "- The roadmap row declares no verify directive.",
    "",
    "- Merge proof: none recorded, so this page makes no claim about reviewer verdicts, changed files or exit codes.",
    "",
  ]
  return lines.join("\n")
}

function writeAtomically(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, content, "utf-8")
  renameSync(tmp, file)
}

/** Build every done feature's page. Pure filesystem work; no UI, no metrics engine. */
export function generateFeatureDocs(options: GenerateFeatureDocsOptions): GenerateFeatureDocsResult {
  const root = options.root
  if (options.date !== undefined && !ISO_DATE.test(options.date)) {
    throw new Error(`--date must be YYYY-MM-DD, got "${options.date}"`)
  }
  const pair = loadRoadmapPair(root)
  const done = (pair.merged.features ?? []).filter(
    (feature) => feature.status === "done" && (!options.only || feature.id === options.only),
  )

  mkdirSync(join(root, "docs", "features"), { recursive: true })

  const summary = writeFeatureReports(root, done, {
    ...(options.date ? { date: options.date } : {}),
    updateVerify: true,
    includeIncomplete: true,
  })
  const built = new Set(summary.written)
  const unsupported = new Map(summary.unsupported.map((entry) => [entry.id, entry.reason]))

  const blocked = new Set(summary.blocked.map((entry) => entry.id))
  const result: GenerateFeatureDocsResult = {
    reports: [],
    incomplete: [...summary.writtenIncomplete],
    legacy: [],
    skipped: [],
    verifyAdded: [...summary.verifyAdded],
    unsupported: [],
  }
  let roadmapDirty = summary.verifyAdded.length > 0

  for (const feature of done) {
    const relative = reportRelativePath(feature.id)
    if (built.has(relative)) {
      result.reports.push(relative)
      continue
    }
    if (blocked.has(feature.id)) {
      result.skipped.push(relative)
      continue
    }
    const reason = unsupported.get(feature.id)
    if (reason) result.unsupported.push({ id: feature.id, reason })

    // A hand-written ticket is the human's: never replace it with a generated page.
    const path = join(root, relative)
    if (existsSync(path)) {
      const existing = readFileSync(path, "utf-8")
      const generated = GENERATED_MARKERS.some((marker) => existing.includes(marker))
      if (existing.trim().length > 100 && !generated) {
        result.skipped.push(relative)
        continue
      }
    }

    writeAtomically(path, renderLegacyFeatureDoc(feature))
    result.legacy.push(relative)
    if (ensureReportVerify(feature)) {
      result.verifyAdded.push(feature.id)
      roadmapDirty = true
    }
  }

  if (options.updateRoadmap !== false && roadmapDirty) {
    writeAtomically(join(root, "docs", "roadmap.json"), JSON.stringify(pair.active, null, 2) + "\n")
    if (pair.finished) {
      writeAtomically(join(root, "docs", "roadmap-finished.json"), JSON.stringify(pair.finished, null, 2) + "\n")
    }
  }
  return result
}

function option(args: string[], name: string): string | undefined {
  const prefix = `--${name}=`
  for (const arg of args) {
    if (arg.startsWith(prefix)) return arg.slice(prefix.length)
  }
  const at = args.indexOf(`--${name}`)
  if (at === -1) return undefined
  const value = args[at + 1]
  return value !== undefined && !value.startsWith("--") ? value : undefined
}

function main(): number {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      [
        "usage: bun run scripts/generate-feature-docs.ts [--date YYYY-MM-DD] [--feature <id>]",
        "",
        "Builds docs/features/<id>.md from the merge proof when one exists,",
        "otherwise regenerates the roadmap-derived page. Registers the report",
        "as a `type: file` verify directive for audit #2.",
      ].join("\n"),
    )
    return 0
  }
  const only = option(args, "feature")
  const date = option(args, "date")
  let result: GenerateFeatureDocsResult
  try {
    result = generateFeatureDocs({
      root: ROOT,
      ...(only ? { only } : {}),
      ...(date ? { date } : {}),
    })
  } catch (error) {
    console.error(`generate-feature-docs: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  for (const report of result.reports) {
    const status = result.incomplete.includes(report) ? "proof incomplete" : "from merge proof"
    console.log(`📄 ${report} (${status})`)
  }
  for (const page of result.legacy) console.log(`📝 ${page} (roadmap fallback)`)
  for (const page of result.skipped) console.log(`⏭  ${page} (hand-written, kept)`)
  if (result.unsupported.length > 0) {
    console.log(`⚠️  ${result.unsupported.length} item(s) have no usable v2 merge proof (roadmap fallback)`)
    // A whole-history run has hundreds of legacy items: name the reasons only
    // when the operator asked for one feature.
    if (only) for (const entry of result.unsupported) console.log(`   ${entry.id}: ${entry.reason}`)
  }
  for (const id of result.verifyAdded) console.log(`🔗 ${id}: verify:file ${reportRelativePath(id)}`)

  console.log(
    `\nDone: ${result.reports.length} from proof, ${result.legacy.length} fallback, ` +
      `${result.skipped.length} kept, ${result.verifyAdded.length} verify directive(s) added`,
  )
  return 0
}

if (import.meta.main) process.exit(main())
