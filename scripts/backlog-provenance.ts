#!/usr/bin/env bun
/**
 * backlog-provenance.ts — a roadmap feature must come from the backlog.
 *
 * The human workflow is one-way: create `docs/backlog/<release>/<ticket>.md`,
 * then press the backlog import button (`nocowboy roadmap import`). The import
 * records the file in the feature's `source` and moves it to
 * `docs/backlog/working/<release>/`; archiving moves it to
 * `docs/backlog/finished/<release>/`.
 *
 * An agent (or a human) can still edit `docs/roadmap.json` directly. This gate
 * closes that hole in code: from v1.24.0 on, every feature must carry a
 * `source` that exists on disk and lives in the folder its status belongs to.
 * A direct addition has no source, so the commit fails.
 *
 * The check is bidirectional, because one direction alone cannot see a desync:
 *   - feature -> file: source exists, sits in the folder its status requires,
 *     and the release folder matches the feature version (below);
 *   - file -> feature: every ticket under `working/` belongs to exactly one
 *     roadmap feature. A file moved into `working/` without an import used to
 *     pass silently, and the TUI then looked out of sync with the plan;
 *   - one ticket, one place: the same ticket may not be queued in the inbox and
 *     imported under `working/` at the same time — that is a copy instead of a
 *     move, or a second import of an already imported ticket.
 *
 * Counts (`working`, `inbox`) are reported on success so "are the two sides in
 * sync?" is one line to read instead of a manual directory comparison.
 *
 * Usage:
 *   bun scripts/backlog-provenance.ts --check [--root <dir>]
 *
 * `--root` exists for tests: they point the gate at a throwaway fixture tree
 * instead of mutating the repository. The check is read-only.
 *
 * The reader is `scripts/lib/roadmap-types.ts` (the same one verify-roadmap and
 * generate-docs use) and version ordering is `compareVersions` from the
 * importer, so the gate can never disagree with the lifecycle it enforces.
 */

import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { loadRoadmapPair, FINISHED_ROADMAP_FILE, ROADMAP_FILE } from "./lib/roadmap-types"
import { compareVersions, releaseDirName } from "../packages/opencode/src/nocowboy/roadmap/backlog-import"
import { inboxReport } from "../packages/opencode/src/nocowboy/roadmap/backlog-inbox-report"
import { releaseAuthority } from "../packages/opencode/src/nocowboy/roadmap/backlog-release-guard"

/** The first release whose backlog provenance is mandatory. */
export const PROVENANCE_VERSION = "v1.24.0"

export const BACKLOG_WORKING_DIR = "docs/backlog/working"
export const BACKLOG_FINISHED_DIR = "docs/backlog/finished"

/**
 * Statuses whose backlog file belongs in `finished/`. `removed` is terminal even
 * though the archive only moves `done`/`abandoned` today: a removed ticket is
 * not active work and must not point back into `working/`.
 */
const TERMINAL_STATUSES = new Set(["done", "abandoned", "removed"])

export interface ProvenanceIssue {
  feature: string
  message: string
}

export interface ProvenanceResult {
  ok: boolean
  /** Features at or after {@link PROVENANCE_VERSION} that were inspected. */
  checked: number
  /** Markdown tickets currently inside `docs/backlog/working/`. */
  working: number
  /** Markdown tickets waiting in the human inbox (`docs/backlog/<release>/`). */
  inbox: number
  issues: ProvenanceIssue[]
}

function normalized(value: string | undefined): string {
  return typeof value === "string" ? value.trim().replace(/\\/g, "/") : ""
}

/**
 * Verify that every roadmap feature introduced at or after v1.24.0 traces back
 * to its backlog file. Legacy features (older than v1.24.0) are exempt from the
 * folder rule, but a source they do declare must still exist.
 *
 * Throws only when the roadmap files cannot be read; a missing backlog file is
 * a finding, not a crash.
 */
export function checkBacklogProvenance(root: string): ProvenanceResult {
  const pair = loadRoadmapPair(root)
  const issues: ProvenanceIssue[] = []
  const sources = new Map<string, string>()
  let checked = 0

  for (const feature of pair.merged.features ?? []) {
    const id = String(feature.id ?? "")
    const version = normalized(feature.version)
    const source = normalized(feature.source)
    const modern = version !== "" && compareVersions(version, PROVENANCE_VERSION) >= 0

    if (!modern) {
      // Legacy feature: the backlog gate did not exist when it was planned, so
      // only a declared source is validated — never required.
      if (source !== "" && !existsSync(join(root, source))) {
        issues.push({
          feature: id,
          message: `roadmap feature ${id} has a backlog source that does not exist: ${source}`,
        })
      }
      continue
    }

    checked++
    const release = releaseDirName(version)

    if (source === "") {
      issues.push({
        feature: id,
        message:
          `roadmap feature ${id} has no backlog source; create docs/backlog/${release}/${id}.md ` +
          `and import it with the backlog button (nocowboy roadmap import)`,
      })
      continue
    }

    if (!existsSync(join(root, source))) {
      issues.push({
        feature: id,
        message: `roadmap feature ${id} has a backlog source that does not exist: ${source}`,
      })
      continue
    }

    const terminal = TERMINAL_STATUSES.has(String(feature.status))
    const folder = `${terminal ? BACKLOG_FINISHED_DIR : BACKLOG_WORKING_DIR}/${release}/`
    if (!source.startsWith(folder)) {
      issues.push({
        feature: id,
        message:
          `roadmap feature ${id} has backlog source ${source}; status ` +
          `"${String(feature.status)}" requires it under ${folder}`,
      })
      continue
    }

    const owner = sources.get(source)
    if (owner) {
      issues.push({
        feature: id,
        message:
          `roadmap feature ${id} reuses backlog source ${source} already used by ${owner}; ` +
          `one backlog file belongs to one feature`,
      })
    } else {
      sources.set(source, id)
    }
  }

  // Inbox vs working/ is one concern — where a file lives versus what the plan
  // says about it — so it lives in the guard (ADR-030): shipped-release tickets,
  // orphans in working/, and one-ticket-one-place.
  const report = inboxReport({
    root,
    owned: new Set(sources.keys()),
    authority: releaseAuthority(pair.active.versions),
  })
  issues.push(...report.issues)

  return { ok: issues.length === 0, checked, working: report.working.length, inbox: report.inbox.length, issues }
}

/** Human-readable report for the CLI and the pre-commit hook. */
export function renderBacklogProvenance(root: string, result: ProvenanceResult): string {
  if (result.ok) {
    return (
      `backlog provenance: OK — ${result.checked} feature(s) at/after ${PROVENANCE_VERSION} trace to docs/backlog/; ` +
      `${result.working} file(s) in working/, ${result.inbox} ticket(s) in the inbox.`
    )
  }
  const lines = [`backlog provenance FAILED in ${join(root, "docs")}: ${result.issues.length} issue(s)`]
  for (const issue of result.issues) lines.push(`  ✗ ${issue.message}`)
  lines.push("", "The import button (nocowboy roadmap import) is the only path into docs/roadmap.json.")
  return lines.join("\n")
}

interface ParsedArgs {
  root: string
  error?: string
  help?: boolean
}

function parseArgs(argv: string[]): ParsedArgs {
  let root = join(import.meta.dir, "..")
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === "--check") continue
    if (arg === "--help" || arg === "-h") return { root: resolve(root), help: true }
    if (arg === "--root") {
      const value = argv[++index]
      if (!value) return { root: resolve(root), error: "--root requires a directory" }
      root = value
      continue
    }
    if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length)
      if (!value) return { root: resolve(root), error: "--root requires a directory" }
      root = value
      continue
    }
    return { root: resolve(root), error: `unknown argument: ${arg}` }
  }
  return { root: resolve(root) }
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const parsed = parseArgs(argv)
  if (parsed.help) {
    process.stdout.write("Usage: bun scripts/backlog-provenance.ts --check [--root <dir>]\n")
    return 0
  }
  if (parsed.error) {
    process.stderr.write(`${parsed.error}\n`)
    return 2
  }

  let result: ProvenanceResult
  try {
    result = checkBacklogProvenance(parsed.root)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`backlog provenance could not read ${ROADMAP_FILE}/${FINISHED_ROADMAP_FILE}: ${message}\n`)
    return 2
  }

  const report = renderBacklogProvenance(parsed.root, result)
  if (result.ok) process.stdout.write(`${report}\n`)
  else process.stderr.write(`${report}\n`)
  return result.ok ? 0 : 1
}

if (import.meta.main) process.exitCode = main()
