// Replaces scripts/verify-roadmap.ts, scripts/generate-docs.ts, scripts/init-roadmap.sh

import { EOL } from "os"
import { join, dirname } from "path"
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, copyFileSync } from "fs"
import { execSync, spawnSync } from "child_process"
import { runShellCommand } from "@/nocowboy/roadmap/shell"
import { createInterface } from "node:readline/promises"
import { commitBacklogImport, formatImportResult, importBacklog } from "@/nocowboy/roadmap/backlog-import"
import { interactiveImportRefusal } from "@/nocowboy/roadmap/backlog-import-guard"
import {
  archiveTerminalFeatures,
  batchEvidencePassed,
  readRoadmapMerged,
  restoreMerged,
  readRoadmapPair,
  recordBatchVerdict,
  requeueFeature,
} from "@/nocowboy/roadmap/archive"
import { normalizeStatus } from "@/nocowboy/roadmap/status"
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import { closeTasksForFinishedFeatures } from "@/nocowboy/roadmap/task-link"
import { roadmapWork } from "@/nocowboy/roadmap/work"
import { runMetricsCli } from "@/nocowboy/roadmap/metrics"
import { runWidthBenchmarkCli } from "@/nocowboy/roadmap/width-benchmark"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"
import { cmd } from "./cmd"
import { UI } from "../ui"

/** True when a roadmap.json exists at `dir` and declares at least one feature. */
function hasFeatures(dir: string): boolean {
  try {
    const raw = readFileSync(join(dir, "docs", "roadmap.json"), "utf-8")
    const data = JSON.parse(raw) as { features?: unknown[] }
    return Array.isArray(data.features) && data.features.length > 0
  } catch {
    return false
  }
}

/** Detect project root: prefer the roadmap that actually has features.
 *
 * A stale empty `docs/roadmap.json` template (e.g. left inside a package
 * directory) must never shadow the real roadmap — that silently turns the
 * whole verification step into a no-op. */
function detectProjectRoot(): string {
  const cwd = process.cwd()
  const candidates: string[] = [cwd]

  try {
    const gitRoot = execSync("git rev-parse --show-toplevel", {
      encoding: "utf-8",
      timeout: 5000,
      // Suppress git's stderr: outside a repo this prints a scary "fatal: not a
      // git repository" even though we handle the failure. NoCowboy works fine
      // outside git — don't leak that message to the user's terminal.
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    candidates.push(gitRoot, dirname(cwd), dirname(dirname(cwd)))
  } catch {
    candidates.push(dirname(cwd), dirname(dirname(cwd)))
  }

  const unique = [...new Set(candidates)]
  // 1. The first candidate whose roadmap actually has features.
  for (const dir of unique) if (hasFeatures(dir)) return dir
  // 2. Otherwise the first candidate that has a roadmap at all.
  for (const dir of unique) if (existsSync(join(dir, "docs", "roadmap.json"))) return dir
  return unique[0] ?? cwd
}

const PROJECT_ROOT = detectProjectRoot()
const DATA_PATH = join(PROJECT_ROOT, "docs", "roadmap.json")
const ATTESTATIONS_DIR = join(PROJECT_ROOT, "docs", "attestations")

/** The workspace package that holds the harness source (`packages/opencode` in
 *  this repo, `packages/nocowboy` in some downstream NoCowboy layouts). */
function detectPackageDir(): string {
  for (const name of ["opencode", "nocowboy"]) {
    const dir = join(PROJECT_ROOT, "packages", name)
    if (existsSync(join(dir, "package.json"))) return dir
  }
  return join(PROJECT_ROOT, "packages", "opencode")
}
const PACKAGE_DIR = detectPackageDir()

// ── Schema (inline, not from scripts/lib to keep it portable) ──────────────

interface VerifyDef { type: string; path?: string; pattern?: string; command?: string }
interface AcceptanceCriterion { check: string; verify: string; critical: boolean }
interface Feature { id: string; title: string; status: string; version?: string; changelog?: string; notes?: string; blocker?: string; subfeatures?: string[]; verify?: VerifyDef[]; acceptance_criteria?: AcceptanceCriterion[]; review?: { started_at?: string; completed_at?: string; failed_at?: string; audit?: { ok?: boolean; at?: string } } }
interface Version { tag: string; date?: string; description: string }
interface RoadmapData { versions: Version[]; features: Feature[] }

// Keep in sync with scripts/lib/roadmap-types.ts + scripts/verify-roadmap.ts.
// "overseer" is the canonical type used by docs/roadmap.json; "reviewer" is kept
// as a legacy alias so older roadmaps keep verifying.
const VALID_VERIFY_TYPES = ["file", "grep", "test", "typecheck", "cmd", "agent", "overseer", "reviewer"]
const VALID_STATUSES = ["done", "merged", "in_review", "planned", "in_progress", "backlog", "abandoned", "blocked", "removed", "cancelled"]

function loadRoadmap(): RoadmapData | null {
  const pair = readRoadmapPair(PROJECT_ROOT)
  return (pair.active as RoadmapData | undefined) ?? null
}

/** Active + finished: the built-in generator and verifier must see history. */
function loadRoadmapMerged(): RoadmapData | null {
  return (readRoadmapMerged(PROJECT_ROOT).data as RoadmapData | undefined) ?? null
}

function resolvePath(ref: string): string {
  if (ref.startsWith("src/")) return join(PACKAGE_DIR, "src", ref.slice(4))
  if (ref.startsWith("packages/") || ref.startsWith("scripts/") || ref.startsWith("docs/") || ref.startsWith(".nocowboy/")) return join(PROJECT_ROOT, ref)
  return join(PROJECT_ROOT, ref)
}

function runCmd(cmd: string, cwd?: string, timeoutMs = 120_000): { ok: boolean; out: string } {
  try {
    const out = execSync(cmd, { cwd: cwd ?? PROJECT_ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs })
    return { ok: true, out: out.trim() }
  } catch (e: any) {
    // `??` must not be used on stderr: an aborted execSync reports an empty
    // string (not null), so `??` would keep "" and silently swallow the error.
    return { ok: false, out: e.stderr?.trim() || e.message || String(e) }
  }
}

function runSpawn(bin: string, args: string[], cwd?: string): { ok: boolean; out: string } {
  try {
    const result = spawnSync(bin, args, { cwd: cwd ?? PROJECT_ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, maxBuffer: 1024 * 1024 })
    return result.status === 0 ? { ok: true, out: (result.stdout ?? "").trim() } : { ok: false, out: (result.stderr ?? "").trim() || `exit code ${result.status}` }
  } catch (e: any) {
    return { ok: false, out: e.message ?? String(e) }
  }
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

const S = UI.Style

// ── Init ───────────────────────────────────────────────────────────────────

const ROADMAP_TEMPLATE: RoadmapData = {
  versions: [{ tag: "v0.1.0", description: "Initial release" }],
  features: [],
}

const ROADMAP_TEMPLATE_MD = `# ROADMAP.md
> generated from docs/roadmap.json — do not edit directly.
> Run \`nocowboy roadmap generate\` to regenerate.
>
> 📋 Roadmap-верификация NoCowboy. Как пользоваться:
>   • \`/backlog-promote "feature"\` → добавить фичу с acceptance criteria
>   • Разработать → \`#route: reviewer verify\` → attestation
>   • Только PASS → DONE → коммит с \`nocowboy roadmap verify\`

_No features planned yet. Add them to \`docs/roadmap.json\`._
`

const CHANGELOG_TEMPLATE_MD = `# CHANGELOG.md
> generated from docs/roadmap.json — do not edit directly.

_No releases yet._
`

function initRoadmap(force: boolean): boolean {
  const dir = join(PROJECT_ROOT, "docs")
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

  if (existsSync(DATA_PATH) && !force) {
    process.stderr.write(`❌ ${DATA_PATH} already exists. Use --force to overwrite.${EOL}`)
    return false
  }

  if (!existsSync(dirname(DATA_PATH))) mkdirSync(dirname(DATA_PATH), { recursive: true })
  writeFileSync(DATA_PATH, JSON.stringify(ROADMAP_TEMPLATE, null, 2) + "\n")
  process.stdout.write(`✅ Created ${DATA_PATH}${EOL}`)

  // Also create docs/attestations directory
  if (!existsSync(ATTESTATIONS_DIR)) {
    mkdirSync(ATTESTATIONS_DIR, { recursive: true })
    writeFileSync(join(ATTESTATIONS_DIR, "README.md"), `# Attestations\n\nPlace reviewer attestation files here: \`docs/attestations/<version>/<feature-id>.md\`\n`)
  }

  // Generate initial .md docs
  generateDocs()

  return true
}

// ── Generate ───────────────────────────────────────────────────────────────

const GENERATED_MARKER = "generated from docs/roadmap.json"

/** Write generated .md file with overwrite protection.
 *  If file exists and doesn't contain GENERATED_MARKER → backup to .backup.md first. */
function safeWriteGenerated(path: string, content: string): void {
  if (existsSync(path)) {
    // Accept both our marker and the repo generator's `<!-- AUTO-GENERATED ... -->`
    // marker (case-insensitively, anywhere in the file), so a fallback to this
    // built-in generator never mistakes an already-generated file for a
    // hand-written one.
    const existing = readFileSync(path, "utf-8").toLowerCase()
    if (!existing.includes(GENERATED_MARKER.toLowerCase())) {
      // Existing file has custom content — backup before overwriting
      const backupPath = path.replace(/\.md$/, ".backup.md")
      copyFileSync(path, backupPath)
      process.stderr.write(`⚠️  Existing ${path} backed up to ${backupPath}${EOL}`)
    }
  }
  writeFileSync(path, content, "utf-8")
}

function generateDocs(): boolean {
  // When the project ships its own generator (this repo does), delegate to it so
  // the CLI and the repo can never produce conflicting formats.
  const repoGenerator = join(PROJECT_ROOT, "scripts", "generate-docs.ts")
  if (existsSync(repoGenerator)) {
    const result = runCmd(`bun run "${repoGenerator}"`)
    if (result.ok) {
      process.stdout.write(result.out + EOL)
      return true
    }
    process.stderr.write(`⚠️  ${repoGenerator} failed, falling back to the built-in generator${EOL}`)
  }

  const data = loadRoadmapMerged()
  if (!data) {
    process.stderr.write(`❌ Not found: ${DATA_PATH}. Run \`nocowboy roadmap init\` first.${EOL}`)
    return false
  }

  const doneFeatures = data.features.filter(f => f.status === "done")
  const reviewFeatures = data.features.filter(f => f.status === "in_review" || f.status === "merged")
  const plannedFeatures = data.features.filter(f => f.status === "planned" || f.status === "in_progress")
  const blockedFeatures = data.features.filter(f => f.status === "blocked")

  // CHANGELOG.md
  let changelog = "# CHANGELOG.md\n> generated from docs/roadmap.json — do not edit directly.\n\n"
  if (doneFeatures.length === 0) {
    changelog += "_No releases yet._\n"
  } else {
    // Group by version
    const byVersion: Record<string, Feature[]> = {}
    for (const f of doneFeatures) {
      const v = f.version ?? "unknown"
      if (!byVersion[v]) byVersion[v] = []
      byVersion[v].push(f)
    }
    for (const [version, features] of Object.entries(byVersion)) {
      changelog += `## ${version}\n\n`
      for (const f of features) {
        changelog += `- ✅ ${f.title}${f.changelog ? ` — ${f.changelog}` : ""}\n`
      }
      changelog += "\n"
    }
  }
  safeWriteGenerated(join(PROJECT_ROOT, "docs", "CHANGELOG.md"), changelog)

  // ROADMAP.md — grouped by version, shows spec status
  let roadmap = "# ROADMAP.md\n> generated from docs/roadmap.json — do not edit directly.\n> Run `nocowboy roadmap generate` to regenerate.\n> 📋 Use `/backlog-promote \"feature\"` to add new features.\n\n"
  const allPlanned = [...reviewFeatures, ...plannedFeatures, ...blockedFeatures]
  if (allPlanned.length === 0) {
    roadmap += "_No features planned._\n"
  } else {
    // Group by version
    const byVersion: Record<string, Feature[]> = {}
    const versionMeta: Record<string, string> = {}
    for (const v of data.versions ?? []) {
      versionMeta[v.tag] = v.description ?? ""
    }
    for (const f of allPlanned) {
      const v = f.version ?? "unsorted"
      if (!byVersion[v]) byVersion[v] = []
      byVersion[v].push(f)
    }
    const specDir = join(PROJECT_ROOT, ".nocowboy", "specs")
    for (const [version, features] of Object.entries(byVersion).sort()) {
      roadmap += `## ${version} — ${versionMeta[version] ?? ""}\n\n`
      for (const f of features) {
        const icon =
          f.status === "blocked"
            ? "🔴"
            : f.status === "in_review" || f.status === "merged"
              ? "🔵"
              : f.status === "in_progress"
                ? "🏗️"
                : "⬜"
        const specPath = join(specDir, `${f.id}.md`)
        const specIcon = existsSync(specPath) ? "📐" : "❓"
        const blocker = f.status === "blocked" && f.blocker ? ` — **Blocked:** ${f.blocker}` : ""
        roadmap += `  - ${icon} ${f.title} ${specIcon}${blocker}\n`
      }
      roadmap += "\n"
    }
  }
  safeWriteGenerated(join(PROJECT_ROOT, "docs", "ROADMAP.md"), roadmap)

  // The backlog is intentionally NOT generated. `docs/backlog/` is the
  // human-owned input; roadmap.json is the plan derived from it. Generating the
  // backlog from the plan inverted that direction and overwrote human ideas.

  process.stdout.write(`Generated:\n  ROADMAP.md   — ${plannedFeatures.length + reviewFeatures.length + blockedFeatures.length} planned\n  CHANGELOG.md — ${doneFeatures.length} done\n`)
  return true
}

// ── Verify ─────────────────────────────────────────────────────────────────

function checkFile(path: string): string | null {
  return existsSync(resolvePath(path)) ? null : `file not found: ${resolvePath(path)}`
}

function checkGrep(path: string, pattern: string): string | null {
  let target = resolvePath(path)
  if (!existsSync(target)) {
    const withTs = target + ".ts"
    if (existsSync(withTs)) target = withTs
  }
  if (!existsSync(target)) return `not found: ${target}`
  const isDir = existsSync(target) && statSync(target).isDirectory()
  // `-e` keeps a pattern that starts with `-` (e.g. "--all") a pattern, not a
  // grep option.
  const args = isDir ? ["-rl", "-e", pattern, target] : ["-l", "-e", pattern, target]
  const result = runSpawn("grep", args, PROJECT_ROOT)
  if (!result.ok || !result.out) return `pattern "${pattern}" not found in ${target}`
  return null
}

function checkTest(path: string): string | null {
  const resolved = resolvePath(path)
  if (!existsSync(resolved)) return `test not found: ${resolved}`
  const rel = resolved.startsWith(PACKAGE_DIR) ? resolved.slice(PACKAGE_DIR.length + 1) : resolved
  // Array args, no shell: a `| tail` pipeline without pipefail masks a
  // failing test behind tail's exit 0 and reports a false green. Matches
  // scripts/verify-roadmap.ts.
  const result = runSpawn("bun", ["test", rel], PACKAGE_DIR)
  return result.ok ? null : `test failed:\n${result.out}`
}

function checkTypecheck(): string | null {
  if (!existsSync(PACKAGE_DIR)) return null // not a NoCowboy project
  const result = runSpawn("bun", ["run", "typecheck"], PACKAGE_DIR)
  return result.ok ? null : result.out
}

function checkAgent(version: string, name: string): string | null {
  const file = join(ATTESTATIONS_DIR, version, `${slugify(name)}.md`)
  return existsSync(file) ? null : `attestation not found: ${file}`
}

/**
 * Overseer (reviewer) attestation gate.
 * Keep the pass/fail rules in sync with scripts/verify-roadmap.ts: a PASS verdict
 * plus at least one ✅ per critical criterion.
 */
function checkOverseer(version: string, name: string, id: string, criteria: AcceptanceCriterion[] | undefined): string | null {
  const file = join(ATTESTATIONS_DIR, version, `${id}.md`)
  if (!existsSync(file)) return `overseer attestation not found: ${file}\n  Run the reviewer agent to verify this feature first.`
  const content = readFileSync(file, "utf-8").trim()
  if (!content) return `attestation is empty: ${file}`
  const lines = content.split("\n")
  const verdictLine = lines.find(l => l.includes("Verdict:") || l.includes("Вердикт:"))
  const isPass = verdictLine ? /PASS/i.test(verdictLine) : false
  const hasFail = verdictLine ? /FAIL/i.test(verdictLine) : false
  const isTemplate = verdictLine && !isPass && !hasFail
  if (isTemplate) return `attestation has default verdict (not PASS/FAIL): ${file}`
  if (!isPass) return `overseer attestation FAILED or missing PASS verdict: ${file}`
  if (criteria && criteria.length > 0) {
    const criticalCriteria = criteria.filter(c => c.critical)
    const passCount = (content.match(/✅/g) || []).length
    // Strict: every critical criterion needs its own ✅, regardless of whether a
    // ❌ is also present. Matches scripts/verify-roadmap.ts.
    if (passCount < criticalCriteria.length) {
      return `overseer attestation has only ${passCount}/${criticalCriteria.length} passed criteria. Critical criteria require PASS.`
    }
  }
  return null
}

function runVerify(v: VerifyDef, feat: Feature): string | null {
  switch (v.type) {
    case "file": return checkFile(v.path ?? "")
    case "grep": return checkGrep(v.path ?? "", v.pattern ?? "")
    case "test": return checkTest(v.path ?? "")
    case "typecheck": return checkTypecheck()
    case "cmd": return checkCmd(v.command ?? v.path ?? "")
    case "agent": return checkAgent(feat.version ?? "unknown", feat.title)
    case "overseer": return checkOverseer(feat.version ?? "unknown", feat.title, feat.id, feat.acceptance_criteria)
    case "reviewer": return checkOverseer(feat.version ?? "unknown", feat.title, feat.id, feat.acceptance_criteria)
    default: return `unknown verify type: ${v.type}`
  }
}

function checkCmd(command: string): string | null {
  // `cmd` directives are arbitrary shell, so keep shell interpretation —
  // but run under pipefail so a failing pipeline stage is not masked by a
  // later one that exits 0.
  const result = runShellCommand(command, PROJECT_ROOT)
  return result.ok ? null : `command failed:\n${result.out}`
}

function verifyRoadmap(opts: { all?: boolean; changed?: string } = {}): number {
  // Delegate to the project's own verifier when present for the same reason as
  // generateDocs: one format, one implementation. Scope is explicit:
  // default = active plan only, --all = active + finished archive,
  // --changed = level-A targeted audit.
  const repoVerifier = join(PROJECT_ROOT, "scripts", "verify-roadmap.ts")
  if (existsSync(repoVerifier)) {
    const flags = [
      opts.all ? "--all" : "",
      opts.changed ? `--changed=${opts.changed}` : "",
    ].filter(Boolean).join(" ")
    // The completion audit runs every implemented feature's tests (minutes), so give
    // it headroom: the default 2-minute runCmd timeout aborts a GREEN roadmap
    // and the aborted execSync then yields a silent false exit 1.
    const result = runCmd(`bun run "${repoVerifier}"${flags ? " " + flags : ""}`, PROJECT_ROOT, 900_000)
    if (result.out) process.stdout.write(result.out + EOL)
    return result.ok ? 0 : 1
  }

  const data = opts.all ? loadRoadmapMerged() : loadRoadmap()
  if (!data) {
    process.stdout.write(`No roadmap.json found at ${DATA_PATH} — skipping verification.${EOL}`)
    return 0
  }

  // An active `done` without a passing review skipped the merged stage (and
  // therefore the audit of its own directives). Finished history is exempt.
  const active = loadRoadmap()
  const unreviewed = (active?.features ?? []).filter((f) => f.status === "done" && f.review?.audit?.ok !== true)
  if (unreviewed.length > 0) {
    process.stderr.write(`Active features marked DONE without a passing audit:${EOL}`)
    for (const f of unreviewed) process.stderr.write(`  ${f.id}: use status "merged" until the audit passes${EOL}`)
    return 1
  }

  const doneFeatures = data.features.filter(
    (f) => (f.status === "done" || f.status === "in_review" || f.status === "merged") && f.verify && f.verify.length > 0,
  )
  if (doneFeatures.length === 0) {
    process.stdout.write(`No DONE/IN_REVIEW/MERGED features with verify directives to check.${EOL}`)
    return 0
  }

  process.stdout.write(`\nVerifying ${doneFeatures.length} DONE/IN_REVIEW features against code\n`)
  let passed = 0, failed = 0, totalDirs = 0, passedDirs = 0

  for (const feat of doneFeatures) {
    process.stdout.write(`  ${feat.title} [${feat.version ?? "?"}]${EOL}`)
    let featOk = true
    for (const v of feat.verify!) {
      totalDirs++
      const label = `${v.type} ${v.path ?? v.pattern ?? v.command ?? ""}`
      const err = runVerify(v, feat)
      if (err) {
        process.stderr.write(`    ❌ ${label}${EOL}`)
        process.stderr.write(`       ${err}${EOL}`)
        featOk = false
      } else {
        process.stdout.write(`    ✅ ${label}${EOL}`)
        passedDirs++
      }
    }
    if (featOk) passed++; else failed++
  }

  process.stdout.write(`\n${passed}/${doneFeatures.length} features passed (${passedDirs}/${totalDirs} directives)${EOL}`)
  if (failed > 0) {
    process.stderr.write(`\n❌ ${failed} feature(s) FAILED verification.${EOL}`)
    return 1
  }
  process.stdout.write(`\n✅ All ${passed} done features verified.${EOL}`)
  return 0
}

// ── Evidence / in-flight repair ───────────────────────────────────────────

/** True when `sha` is already in the trunk (`git merge-base --is-ancestor`). */
function isAncestor(root: string, sha: string): boolean {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], { cwd: root, stdio: "ignore" })
  return result.status === 0
}

/**
 * Record an explicit pre-gate waiver for merged rows that have no batch-review
 * verdict but ARE proven in the trunk. Never invents evidence for a merge that
 * cannot be proven; prints the proof it used.
 */
function waiveBatch(options: { apply: boolean; reason: string }): number {
  const merged = readRoadmapMerged(PROJECT_ROOT)
  if (!merged.data) {
    process.stderr.write(`❌ could not read docs/roadmap.json${EOL}`)
    return 1
  }
  const pending = (merged.data.features ?? []).filter(
    (feature) => normalizeStatus(feature?.status) === "merged" && !batchEvidencePassed(feature),
  )
  if (pending.length === 0) {
    process.stdout.write(`Nothing to waive: every merged row carries batch-review evidence.${EOL}`)
    return 0
  }
  let waived = 0
  let unproven = 0
  for (const feature of pending) {
    const id = String(feature.id)
    const sha = typeof feature.review?.merged_sha === "string" ? feature.review.merged_sha : ""
    if (!sha || !isAncestor(PROJECT_ROOT, sha)) {
      unproven += 1
      process.stdout.write(`skip ${id}: no merged_sha proves its merge in HEAD${EOL}`)
      continue
    }
    if (options.apply) {
      const written = recordBatchVerdict(
        PROJECT_ROOT,
        id,
        { status: "waived", reason: options.reason, at: new Date().toISOString() },
        { clearFailedAudit: true },
      )
      if (!written.ok) {
        process.stderr.write(`❌ ${id}: ${written.error ?? "could not record the waiver"}${EOL}`)
        return 1
      }
    }
    waived += 1
    process.stdout.write(`${options.apply ? "waived" : "would waive"} ${id} (${sha.slice(0, 12)})${EOL}`)
  }
  process.stdout.write(
    `${options.apply ? "Recorded" : "Would record"} ${waived} waiver(s); ${unproven} row(s) unproven.${EOL}`,
  )
  return unproven > 0 && waived === 0 ? 1 : 0
}

/**
 * Repair phantom in-flight rows: a status row without a worktree is not work.
 *
 * This is the recovery half of the demotion fix. Run it with the roadmap run
 * STOPPED. Proof is `git merge-base --is-ancestor <merged_sha> HEAD`: a row whose
 * merge is in the trunk goes back to `merged` (the audit can then promote it); a
 * row with no proof goes back to `planned` (the pool will provision real work).
 */
async function repairInflight(options: { apply: boolean }): Promise<number> {
  const listed = await TaskWorktree.status({ root: PROJECT_ROOT })
  if (!listed.ok) {
    process.stderr.write(`❌ cannot list task worktrees (refusing to guess): ${listed.error}${EOL}`)
    return 1
  }
  const worktrees = new Set(listed.items.map((item) => item.id))
  const roadmap = readRoadmapMerged(PROJECT_ROOT)
  if (!roadmap.data) {
    process.stderr.write(`❌ could not read docs/roadmap.json${EOL}`)
    return 1
  }
  const rows = (roadmap.data.features ?? []).filter((feature: any) => {
    const status = normalizeStatus(feature?.status)
    return status === "in_progress" || status === "in_review"
  })
  if (rows.length === 0) {
    process.stdout.write(`Nothing to repair: no in_progress/in_review rows.${EOL}`)
    return 0
  }

  let repaired = 0
  for (const feature of rows) {
    const id = String(feature.id)
    const sha = typeof feature.review?.merged_sha === "string" ? feature.review.merged_sha : ""
    const proven = sha.length > 0 && isAncestor(PROJECT_ROOT, sha)
    const hasWorktree = worktrees.has(id)
    const action = proven ? "merged" : hasWorktree ? "leave" : "planned"
    process.stdout.write(
      `${options.apply ? "" : "[dry-run] "}${id}: ${action} (worktree: ${hasWorktree ? "yes" : "no"}, ` +
        `merge in trunk: ${proven ? `yes ${sha.slice(0, 12)}` : "no"})${EOL}`,
    )
    if (action === "leave" || !options.apply) {
      if (action !== "leave") repaired += 1
      continue
    }
    if (action === "merged") {
      // Repair path: the commit is already proven in HEAD (printed above), so a
      // legacy row without the v2 artifact can still return to `merged`.
      const restored = restoreMerged(
        PROJECT_ROOT,
        id,
        sha,
        "repair: a completion-audit demotion or a crashed run took the row out of merged",
      )
      if (!restored.ok) {
        process.stderr.write(`❌ ${id}: ${restored.error ?? "could not restore merged"}${EOL}`)
        continue
      }
      if (hasWorktree) {
        const aborted = await TaskWorktree.abort({
          root: PROJECT_ROOT,
          id,
          reason: "repair: its merge is already in the trunk",
        })
        if (!aborted.ok) process.stderr.write(`⚠️  ${id}: worktree not removed (${aborted.error ?? "unknown"})${EOL}`)
      }
      repaired += 1
      continue
    }
    const requeued = requeueFeature(PROJECT_ROOT, id, "no worktree and no merge proof: requeued as planned")
    if (!requeued.ok) process.stderr.write(`❌ ${id}: ${requeued.error ?? "could not requeue"}${EOL}`)
    else repaired += 1
  }
  process.stdout.write(`${options.apply ? "Repaired" : "Would repair"} ${repaired} of ${rows.length} row(s).${EOL}`)
  return 0
}

// ── Command registrations ──────────────────────────────────────────────────

/**
 * Ask the person at the terminal before moving files out of the human inbox.
 * Returns false on anything that is not an explicit yes — including EOF.
 */
async function confirmBacklogImport(): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await rl.question("Import docs/backlog/ into docs/roadmap.json? [y/N] ")
    return /^(y|yes)$/i.test(answer.trim())
  } finally {
    rl.close()
  }
}

export const RoadmapCommand = cmd({
  command: "roadmap",
  describe: "manage project roadmap (docs/roadmap.json)",
  builder: (yargs: any) =>
    yargs
      .command({
        command: "init",
        describe: "create docs/roadmap.json with template",
        builder: (y: any) => y.option("force", { type: "boolean", describe: "overwrite existing roadmap.json", default: false }),
        handler: (args: any) => { process.exit(initRoadmap(args.force) ? 0 : 1) },
      })
      .command({
        command: "generate",
        describe: "regenerate ROADMAP.md and CHANGELOG.md from roadmap.json (docs/backlog/ is human-owned)",
        handler: () => { process.exit(generateDocs() ? 0 : 1) },
      })
      .command({
        command: "verify",
        describe: "verify completed features against code (default: active plan; --all: everything incl. implemented)",
        builder: (y: any) =>
          y
            .option("all", {
              type: "boolean",
              default: false,
              describe: "verify the finished archive too (slow: every historical feature's tests)",
            })
            .option("changed", {
              type: "string",
              describe: "level-A audit: only features whose directives intersect these comma-separated paths",
            }),
        handler: (args: any) => { process.exit(verifyRoadmap({ all: args.all, changed: args.changed })) },
      })
      .command({
        command: "import",
        describe: "add new items from docs/backlog/ to docs/roadmap.json and move them to backlog/working/",
        handler: async () => {
          // The backlog is a human inbox. An agent tool call has no terminal, so
          // it is refused before a single file is read; a person gets an explicit
          // confirmation. There is no bypass flag on purpose.
          const refusal = interactiveImportRefusal(process.stdin.isTTY === true)
          if (refusal) {
            process.stderr.write(refusal + EOL)
            process.exit(1)
          }
          // The import mutates the trunk. While a roadmap run owns it, a second
          // process must not append to the same roadmap.
          try {
            WorkspaceLease.assertCommandAllowed(PROJECT_ROOT, "roadmap import")
          } catch (error) {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}${EOL}`)
            process.exit(1)
          }
          if (!(await confirmBacklogImport())) {
            process.stderr.write(`Cancelled — nothing was imported.${EOL}`)
            process.exit(1)
          }
          const result = importBacklog(PROJECT_ROOT)
          process.stdout.write(formatImportResult(result) + EOL)
          if (!result.ok) process.exit(1)
          if (result.added > 0) {
            generateDocs()
            const commit = commitBacklogImport(PROJECT_ROOT, result.movedSources)
            if (commit.error) process.stderr.write(`⚠️  ${commit.error}${EOL}`)
          }
          process.exit(0)
        },
      })
      .command({
        command: "work <id>",
        describe: "start an isolated worktree for a roadmap item and link its single NUTAUSIK task",
        builder: (y: any) =>
          y.option("base", {
            type: "string",
            describe: "branch to base the worktree on (defaults to the current trunk branch)",
          }),
        handler: async (args: any) => {
          const result = await roadmapWork({ root: PROJECT_ROOT, id: args.id, base: args.base })
          if (!result.ok) {
            process.stderr.write(`❌ ${result.error}${EOL}`)
            if (result.logPath) process.stderr.write(`log: ${result.logPath}${EOL}`)
            process.exit(1)
          }
          process.stdout.write(`${result.created ? "Created" : "Re-attached"} worktree for "${result.info.id}"${EOL}`)
          process.stdout.write(`directory: ${result.info.directory}${EOL}`)
          process.stdout.write(`branch: ${result.info.branch}${EOL}`)
          if (result.task) {
            process.stdout.write(
              `NUTAUSIK task: ${result.task.slug} (${result.task.created ? "created" : "reused"}, ${result.task.status})${EOL}`,
            )
          }
          for (const warning of result.warnings ?? []) process.stderr.write(`⚠️  ${warning}${EOL}`)
          process.exit(0)
        },
      })
      .command({
        command: "metrics",
        describe: "print per-item phase metrics for a roadmap run (throughput, wall time, p50/p90, bottleneck)",
        builder: (y: any) =>
          y
            .option("run", { type: "string", describe: "run id (default: the most recent recorded run)" })
            .option("json", { type: "boolean", default: false, describe: "machine-readable output: { run, summary, items }" }),
        handler: (args: any) => {
          process.exit(runMetricsCli({ root: PROJECT_ROOT, run: args.run, json: args.json }))
        },
      })
      .command({
        command: "benchmark-width",
        describe: "run the deterministic 4/6/8 (and 10/12) batch-width benchmark over one synthetic item set",
        builder: (y: any) =>
          y
            .option("widths", { type: "string", describe: "comma-separated widths (default 4,6,8,10,12)" })
            .option("base", { type: "string", describe: "baseline width (default 4)" })
            .option("max", { type: "string", describe: "production cap used in the cap decision (default ROADMAP_PARALLEL_MAX)" })
            .option("json", { type: "boolean", default: false, describe: "machine-readable full report" })
            .option("markdown", { type: "boolean", default: false, describe: "markdown table for docs/analysis" }),
        handler: (args: any) => {
          process.exit(
            runWidthBenchmarkCli({ widths: args.widths, base: args.base, max: args.max, json: args.json, markdown: args.markdown }),
          )
        },
      })
      .command({
        command: "waive-batch",
        describe: "record an explicit pre-gate batch-review waiver for merged rows proven in the trunk (default: dry-run)",
        builder: (y: any) =>
          y
            .option("apply", { type: "boolean", default: false, describe: "write the waivers (default: dry-run)" })
            .option("reason", {
              type: "string",
              default: "merged before the batch-review gate existed; the merge is proven in the trunk",
              describe: "recorded reason on every waived row",
            }),
        handler: (args: any) => process.exit(waiveBatch({ apply: args.apply === true, reason: String(args.reason) })),
      })
      .command({
        command: "repair-inflight",
        describe: "repair phantom in_progress/in_review rows (no worktree) using trunk proof; run with the roadmap run STOPPED (default: dry-run)",
        builder: (y: any) =>
          y.option("apply", { type: "boolean", default: false, describe: "write the repairs (default: dry-run)" }),
        handler: async (args: any) => process.exit(await repairInflight({ apply: args.apply === true })),
      })
      .command({
        command: "close-tasks",
        describe: "close NUTAUSIK tasks whose roadmap feature is already done (one-time board repair)",
        builder: (y: any) =>
          y.option("apply", { type: "boolean", default: false, describe: "close the tasks (default: dry-run)" }),
        handler: async (args: any) => {
          const roadmap = readRoadmapPair(PROJECT_ROOT)
          const done = new Set<string>(
            [...(roadmap.active?.features ?? []), ...(roadmap.finished?.features ?? [])]
              .filter((feature: any) => normalizeStatus(feature?.status) === "done")
              .map((feature: any) => String(feature.id)),
          )
          if (!args.apply) {
            process.stdout.write(`Would scan active tasks against ${done.size} done feature(s). Re-run with --apply.${EOL}`)
            process.exit(0)
          }
          const result = await closeTasksForFinishedFeatures({ root: PROJECT_ROOT, doneFeatures: done })
          if (!result.ok) {
            process.stderr.write(`❌ ${result.error ?? "close-tasks failed"}${EOL}`)
            process.exit(1)
          }
          for (const slug of result.closed) process.stdout.write(`closed ${slug}${EOL}`)
          for (const warning of result.warnings) process.stderr.write(`⚠️  ${warning}${EOL}`)
          process.stdout.write(`Closed ${result.closed.length} stale task(s); kept ${result.kept.length} active.${EOL}`)
          process.exit(0)
        },
      })
      .command({
        command: "archive",
        describe: "move done/abandoned features from docs/roadmap.json to docs/roadmap-finished.json (and backlog files to backlog/finished/)",
        handler: () => {
          const result = archiveTerminalFeatures(PROJECT_ROOT)
          if (!result.ok) {
            process.stderr.write(`❌ ${result.error ?? "archive failed"}${EOL}`)
            process.exit(1)
          }
          for (const warning of result.warnings) process.stderr.write(`⚠️  ${warning}${EOL}`)
          process.stdout.write(
            `Archived ${result.moved} feature(s) to docs/roadmap-finished.json; moved ${result.backlogFilesMoved} backlog file(s) to docs/backlog/finished/.${EOL}`,
          )
          if (result.moved > 0) generateDocs()
          process.exit(0)
        },
      })
      .demandCommand(),
  async handler() {},
})
