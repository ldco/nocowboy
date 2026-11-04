// Isolated task worktrees — one branch and one directory per roadmap item.
//
// The roadmap conductor used to implement every item in the human's working
// tree: a half-finished stage leaked into the next one, and a broken stage could
// not be abandoned without touching the code the user was editing. This module
// gives each item its own git worktree and branch, so concurrent workers cannot
// overwrite each other and the trunk stays clean until a verified merge.
//
// Layout (inside the repository, but gitignored):
//
//   .nocowboy/worktrees/<item-id>      ← worktree directory
//   task/<item-id>                     ← branch, based on the trunk at start
//
// The base branch is recorded in git config (`branch.<name>.nocowboyBase`) for
// the same reason the sandbox orchestration records it: a branch created with
// `git worktree add -b` has no memory of where it came from, so merge-back would
// otherwise have to guess a base.
//
// Everything here is synchronous on purpose: a finish is a short sequence of
// git commands, and blocking between them is what prevents two parallel merges
// from interleaving in this process.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { archiveTerminalFeatures, markFeatureInReview } from "./archive"

/** Every task branch shares this prefix. */
export const TASK_BRANCH_PREFIX = "task/"

/** Worktrees live here, relative to the repository root. */
export const WORKTREE_DIR = ".nocowboy/worktrees"

/** The git config key that records the branch a task worktree was based on. */
export const BASE_CONFIG_KEY = "nocowboyBase"

/** Files a roadmap stage may leave dirty in the trunk and that `finish` commits. */
export const ROADMAP_DOC_PATHS = [
  "docs/roadmap.json",
  "docs/roadmap-finished.json",
  "docs/ROADMAP.md",
  "docs/CHANGELOG.md",
  "docs/features",
  "docs/attestations",
]

/**
 * The human-owned backlog: one folder, with the inbox at its root and the
 * harness-managed `working/` and `finished/` archives inside it.
 *
 * The direction is fixed: humans write the backlog, `docs/roadmap.json` is the
 * plan derived from it. Automation may append ideas and move a file along
 * inbox → working → finished, but a stage must never delete or rename one away
 * — a "docs consolidation" has no business destroying the user's research.
 */
export const HUMAN_BACKLOG_PATHS = ["docs/backlog"]

/** True for a file or directory inside the human-owned backlog. */
export function isHumanBacklogPath(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "")
  return HUMAN_BACKLOG_PATHS.some((entry) => normalized === entry || normalized.startsWith(entry + "/"))
}

export interface TaskWorktreeInfo {
  id: string
  /** Absolute path of the worktree directory. */
  directory: string
  /** Branch name (`task/<id>`). */
  branch: string
  /** The trunk branch the worktree was based on, when known. */
  base?: string
}

export interface WorktreeStep {
  cwd: "root" | "worktree"
  args: string[]
  description: string
}

/**
 * A git-safe slug for a roadmap item id. Roadmap ids are written by humans and
 * by generators, so this is a trust boundary: the result is used both as a path
 * segment and as a ref name. Reject anything git would reject instead of
 * silently mangling it.
 */
export function normalizeID(input: string): string | undefined {
  const safe = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/[-._]+$/, "")
    .slice(0, 80)
    .replace(/[-._]+$/, "")
  if (!safe || safe === "." || safe === "..") return undefined
  if (safe.includes("..")) return undefined
  if (safe.endsWith(".lock")) return undefined
  return safe
}

export function taskBranch(id: string): string {
  return `${TASK_BRANCH_PREFIX}${id}`
}

export function worktreePath(root: string, id: string): string {
  return path.join(root, WORKTREE_DIR, id)
}

/** True when `directory` is the task-worktree root itself (not a child). */
export function isTaskWorktreeRoot(root: string, directory: string): boolean {
  const base = path.join(root, WORKTREE_DIR)
  return path.resolve(directory) === path.resolve(base) || path.resolve(directory).startsWith(path.resolve(base) + path.sep)
}

export function planCreate(input: { root: string; id: string; base: string }): { info: TaskWorktreeInfo; steps: WorktreeStep[] } {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return {
    info: { id: input.id, directory, branch, base: input.base },
    steps: [
      {
        cwd: "root",
        args: ["worktree", "add", "-b", branch, directory, input.base],
        description: `create worktree ${directory} on ${branch} from ${input.base}`,
      },
      {
        cwd: "root",
        args: ["config", `branch.${branch}.${BASE_CONFIG_KEY}`, input.base],
        description: `record base branch ${input.base}`,
      },
    ],
  }
}

/**
 * Steps after the worktree's pending work has been committed. The rebase target
 * is the trunk's *current* HEAD (the runner passes the SHA), not the recorded
 * base: another task may have merged while this one was working.
 */
export function planFinish(input: {
  root: string
  id: string
  rebaseOnto: string
}): { info: TaskWorktreeInfo; steps: WorktreeStep[] } {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return {
    info: { id: input.id, directory, branch },
    steps: [
      { cwd: "worktree", args: ["rebase", input.rebaseOnto], description: `rebase ${branch} onto ${input.rebaseOnto}` },
      { cwd: "root", args: ["merge", "--ff-only", branch], description: `fast-forward merge ${branch}` },
      { cwd: "root", args: ["worktree", "remove", "--force", directory], description: `remove worktree ${directory}` },
      { cwd: "root", args: ["branch", "-d", branch], description: `delete branch ${branch}` },
    ],
  }
}

export function planAbort(input: { root: string; id: string }): WorktreeStep[] {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return [
    { cwd: "root", args: ["worktree", "remove", "--force", directory], description: `remove worktree ${directory}` },
    { cwd: "root", args: ["branch", "-D", branch], description: `delete branch ${branch}` },
  ]
}

/** One `git worktree list --porcelain` entry. */
export interface ListedWorktree {
  path: string
  branch?: string
  head?: string
  detached?: boolean
}

export function parseWorktreeList(text: string): ListedWorktree[] {
  const out: ListedWorktree[] = []
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith("worktree ")) {
      out.push({ path: line.slice("worktree ".length).trim() })
      continue
    }
    const current = out[out.length - 1]
    if (!current) continue
    if (line.startsWith("branch ")) current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "")
    else if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length).trim()
    else if (line === "detached") current.detached = true
  }
  return out
}

/** The task worktrees belonging to this repository. */
export function taskWorktrees(root: string, listed: ListedWorktree[]): TaskWorktreeInfo[] {
  const dir = path.join(root, WORKTREE_DIR)
  return listed
    .filter((entry) => entry.branch?.startsWith(TASK_BRANCH_PREFIX) === true)
    .filter((entry) => path.resolve(entry.path).startsWith(path.resolve(dir) + path.sep))
    .map((entry) => ({
      id: (entry.branch ?? "").slice(TASK_BRANCH_PREFIX.length),
      directory: path.resolve(entry.path),
      branch: entry.branch ?? "",
    }))
}

export interface StatusEntry {
  path: string
  /** Original path for a rename/copy; equal to `path` otherwise. */
  from?: string
  code: string
}

/** Parse `git status --porcelain` (v1) lines, including rename arrows. */
export function parseStatus(text: string): StatusEntry[] {
  const out: StatusEntry[] = []
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue
    const code = raw.slice(0, 2)
    let file = raw.slice(3).trim()
    if (!file) continue
    let from: string | undefined
    const arrow = " -> "
    const at = file.indexOf(arrow)
    if (at >= 0) {
      from = file.slice(0, at).trim()
      file = file.slice(at + arrow.length).trim()
    }
    out.push({ path: unquote(file), ...(from ? { from: unquote(from) } : {}), code })
  }
  return out
}

function unquote(value: string): string {
  const v = value.trim()
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string
    } catch {
      return v.slice(1, -1)
    }
  }
  return v
}

/** Changes that destroy human backlog entries: deletions and renames away. */
export function humanBacklogDestroyed(entries: StatusEntry[]): StatusEntry[] {
  return entries.filter((entry) => {
    const deleted = entry.code.includes("D")
    const fromProtected = entry.from !== undefined && isHumanBacklogPath(entry.from)
    if (deleted) return isHumanBacklogPath(entry.path) || fromProtected
    // `R` moves the entry elsewhere: from the human backlog is a loss even
    // though the destination exists under a different name.
    return entry.code.includes("R") && fromProtected && !isHumanBacklogPath(entry.path)
  })
}

/** Parse `git diff --name-status` lines (A/M/D/R100<TAB>paths...). */
export function parseNameStatus(text: string): StatusEntry[] {
  const out: StatusEntry[] = []
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    const parts = line.split("\t")
    if (parts.length < 2) continue
    const code = parts[0].trim()
    const first = unquote(parts[1])
    const second = parts[2] ? unquote(parts[2]) : undefined
    out.push(second ? { code, path: second, from: first } : { code, path: first })
  }
  return out
}

/**
 * Refuse to finish a stage that deletes or archives the human backlog. Both the
 * worktree's pending changes and the commits already on the task branch are
 * checked, so a deletion cannot slip in either before or during `finish`.
 */
export function humanBacklogGuard(
  directory: string,
  base: string | undefined,
): { ok: true } | { ok: false; error: string } {
  const pending = git(directory, ["status", "--porcelain", "--untracked-files=all"])
  if (!pending.ok) return { ok: false, error: failure(pending, "failed to read worktree status") }
  const violations = humanBacklogDestroyed(parseStatus(pending.stdout))

  if (base) {
    // Three-dot, not two: `base HEAD` would also show files the TRUNK added
    // after the branch was created, and a new human backlog file landing in
    // the trunk mid-stage would look like the stage deleted it.
    const diff = git(directory, ["diff", "--name-status", `${base}...HEAD`])
    if (diff.ok) violations.push(...humanBacklogDestroyed(parseNameStatus(diff.stdout)))
  }

  if (violations.length === 0) return { ok: true }
  return {
    ok: false,
    error: [
      "refusing to finish: this stage deletes or archives human-owned backlog files.",
      ...violations.map((entry) => `  ${entry.code} ${entry.from ? `${entry.from} -> ${entry.path}` : entry.path}`),
      "",
      "`docs/backlog/` is input. `docs/roadmap.json` is the plan",
      "that comes AFTER them — never their source. Restore the files and finish again.",
      "Nothing was committed.",
    ].join("\n"),
  }
}

/** True when the path may be auto-committed by `finish` (roadmap metadata only). */
export function isRoadmapDocPath(file: string): boolean {
  const normalized = file.replace(/\\/g, "/")
  return ROADMAP_DOC_PATHS.some((allowed) => normalized === allowed || normalized.startsWith(allowed + "/"))
}

/** Split a dirty trunk into the paths finish may commit and the ones it must refuse. */
export function classifyTrunkChanges(entries: StatusEntry[]): { allowed: StatusEntry[]; blocked: StatusEntry[] } {
  return {
    allowed: entries.filter((entry) => isRoadmapDocPath(entry.path) && (!entry.from || isRoadmapDocPath(entry.from))),
    blocked: entries.filter((entry) => !isRoadmapDocPath(entry.path) || (entry.from !== undefined && !isRoadmapDocPath(entry.from))),
  }
}

/** The trunk's uncommitted changes outside roadmap metadata. */
export function trunkChanges(root: string): { ok: true; blocked: string[] } | { ok: false; error: string } {
  const status = git(root, ["status", "--porcelain", "--untracked-files=all"])
  if (!status.ok) return { ok: false, error: failure(status, "failed to read trunk status") }
  return { ok: true, blocked: classifyTrunkChanges(parseStatus(status.stdout)).blocked.map((entry) => entry.path) }
}

/** Files named in a rebase/merge failure, deduped. */
export function conflictsFromOutput(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (file: string) => {
    const value = file.trim()
    if (!value || seen.has(value)) return
    seen.add(value)
    out.push(value)
  }
  for (const line of text.split("\n")) {
    const plain = /Merge conflict in (.+?)\s*$/.exec(line.trim())
    if (plain) {
      add(plain[1])
      continue
    }
    const tagged = /CONFLICT \([^)]*\):\s*(.+?)(?:\s+(?:deleted|modified|added|renamed)\b.*)?$/.exec(line.trim())
    if (tagged) add(tagged[1])
  }
  return out
}

// ── Git runner ────────────────────────────────────────────────────────────

export interface GitResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
}

export interface AuditCheck {
  name: string
  ok: boolean
  detail?: string
}

export interface MergeAudit {
  ok: boolean
  checks: AuditCheck[]
}

/**
 * Deterministic post-merge audit of the merge itself (not the feature's
 * behaviour — that is the roadmap-wide audit). A fast-forward merge must leave
 * HEAD exactly on the branch tip and the same tree; a mismatch means the merge
 * did not land what the branch contained, so the trunk is rolled back.
 */
export function evaluateMergeAudit(input: {
  head: string
  branchTip: string
  ancestor: boolean
  treeEqual: boolean
  trunkDirty: string[]
}): MergeAudit {
  const checks: AuditCheck[] = [
    { name: "head-is-branch-tip", ok: input.head === input.branchTip, detail: `${input.head.slice(0, 12)} vs ${input.branchTip.slice(0, 12)}` },
    { name: "branch-in-trunk-history", ok: input.ancestor },
    { name: "tree-matches-branch", ok: input.treeEqual },
    ...(input.trunkDirty.length > 0
      ? [{ name: "trunk-clean-after-merge", ok: false, detail: input.trunkDirty.join(", ") } satisfies AuditCheck]
      : [{ name: "trunk-clean-after-merge", ok: true } satisfies AuditCheck]),
  ]
  return { ok: checks.every((check) => check.ok), checks }
}

function git(cwd: string, args: string[]): GitResult {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const decoder = new TextDecoder()
  return {
    ok: proc.exitCode === 0,
    code: proc.exitCode,
    // Porcelain status is XY-prefixed: trimming the leading space would turn
    // " M docs/roadmap.json" into "M docs/roadmap.json" and corrupt the path.
    stdout: decoder.decode(proc.stdout).replace(/\r?\n+$/, ""),
    stderr: decoder.decode(proc.stderr).trim(),
  }
}

function failure(result: GitResult, fallback: string): string {
  return result.stderr || result.stdout || fallback
}

/** Resolve the repository root and refuse a linked worktree as the operator. */
function locateRoot(root: string): { ok: true; root: string } | { ok: false; error: string } {
  const top = git(root, ["rev-parse", "--show-toplevel"])
  if (!top.ok) return { ok: false, error: `not a git repository: ${failure(top, root)}` }
  const repo = path.resolve(top.stdout.trim())
  const gitDir = git(repo, ["rev-parse", "--absolute-git-dir"])
  const common = git(repo, ["rev-parse", "--git-common-dir"])
  if (!gitDir.ok || !common.ok) return { ok: true, root: repo }
  const commonAbs = path.resolve(repo, common.stdout.trim())
  if (path.resolve(gitDir.stdout.trim()) !== commonAbs) {
    return {
      ok: false,
      error: `run this from the primary worktree (${repo}), not from a linked worktree`,
    }
  }
  return { ok: true, root: repo }
}

function currentBranch(root: string): string | undefined {
  const result = git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
  if (!result.ok) return undefined
  const branch = result.stdout.trim()
  return branch && branch !== "HEAD" ? branch : undefined
}

function branchExists(root: string, branch: string): boolean {
  return git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok
}

function baseFor(root: string, branch: string): string | undefined {
  const result = git(root, ["config", "--get", `branch.${branch}.${BASE_CONFIG_KEY}`])
  return result.ok && result.stdout.trim() ? result.stdout.trim() : undefined
}

/** Keep the worktree directory out of `git status` without editing a tracked file. */
function ensureExcluded(root: string): void {
  const probe = git(root, ["check-ignore", "-q", `${WORKTREE_DIR}/`])
  if (probe.ok) return
  const exclude = git(root, ["rev-parse", "--git-path", "info/exclude"])
  if (!exclude.ok) return
  const file = path.resolve(root, exclude.stdout.trim())
  mkdirSync(path.dirname(file), { recursive: true })
  const current = existsSync(file) ? readFileSync(file, "utf-8") : ""
  const entry = `/${WORKTREE_DIR}/`
  if (current.split("\n").some((line) => line.trim() === entry || line.trim() === `${WORKTREE_DIR}/`)) return
  writeFileSync(file, `${current}${current.endsWith("\n") || current === "" ? "" : "\n"}${entry}\n`)
}

export type StartResult =
  | { ok: true; info: TaskWorktreeInfo; created: boolean }
  | { ok: false; error: string }

function runVerify(directory: string, commands: string[]): { ok: true } | { ok: false; error: string } {
  for (const command of commands) {
    const proc = Bun.spawnSync(["bash", "-lc", command], {
      cwd: directory,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15 * 60 * 1000,
    })
    if (proc.exitCode === 0) continue
    const decoder = new TextDecoder()
    const output = `${decoder.decode(proc.stdout)}\n${decoder.decode(proc.stderr)}`.trim()
    const tail = output.split("\n").slice(-30).join("\n")
    return {
      ok: false,
      error: [
        `verification failed in the worktree: ${command}`,
        tail ? `\n${tail}` : "",
        "\nThe task branch is untouched; fix it, verify again, then finish.",
      ].join(""),
    }
  }
  return { ok: true }
}

export type FinishResult =
  | { ok: true; info: TaskWorktreeInfo; sha: string; committed: boolean; warnings: string[]; audit: MergeAudit }
  | { ok: false; error: string; conflicts?: string[]; merged?: boolean; rolledBack?: boolean; audit?: MergeAudit }

export type AbortResult = { ok: true; info: TaskWorktreeInfo; warnings: string[] } | { ok: false; error: string }

/**
 * Create (or re-attach) the worktree for an item. Idempotent: a second call
 * after a crash returns the existing branch instead of failing the stage.
 */
export function start(input: { root: string; id: string; base?: string }): StartResult {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const located = locateRoot(input.root)
  if (!located.ok) return { ok: false, error: located.error }
  const root = located.root

  const branch = taskBranch(id)
  const directory = worktreePath(root, id)

  const listed = git(root, ["worktree", "list", "--porcelain"])
  if (!listed.ok) return { ok: false, error: failure(listed, "failed to list worktrees") }
  const existing = taskWorktrees(root, parseWorktreeList(listed.stdout)).find((item) => item.id === id)
  if (existing) {
    return { ok: true, info: { ...existing, base: baseFor(root, branch) }, created: false }
  }

  const base = (input.base ?? "").trim() || currentBranch(root)
  if (!base) {
    return { ok: false, error: "the main workspace is on a detached HEAD; check out a branch before starting a task worktree" }
  }
  const verified = git(root, ["rev-parse", "--verify", `${base}^{commit}`])
  if (!verified.ok) return { ok: false, error: `base does not resolve to a commit: ${base}` }

  if (existsSync(directory)) {
    return {
      ok: false,
      error: `worktree directory already exists but is not registered: ${directory}. Run worktree(action="abort", id="${id}") to clean it up.`,
    }
  }

  ensureExcluded(root)
  mkdirSync(path.dirname(directory), { recursive: true })

  // Reuse an orphaned branch (previous crash after `worktree add` failed): the
  // branch holds the work and a fresh branch would strand it.
  const steps: WorktreeStep[] = branchExists(root, branch)
    ? [
        {
          cwd: "root",
          args: ["worktree", "add", directory, branch],
          description: `re-attach worktree ${directory} to ${branch}`,
        },
        {
          cwd: "root",
          args: ["config", `branch.${branch}.${BASE_CONFIG_KEY}`, base],
          description: `record base branch ${base}`,
        },
      ]
    : planCreate({ root, id, base }).steps

  for (const step of steps) {
    const cwd = step.cwd === "root" ? root : directory
    const result = git(cwd, step.args)
    if (!result.ok) return { ok: false, error: `${step.description}: ${failure(result, "git failed")}` }
  }

  return { ok: true, info: { id, directory, branch, base }, created: true }
}

/** Commit the trunk's roadmap-doc changes so the rebase has a clean history. */
function commitTrunkDocs(root: string, id: string): { ok: true; committed: boolean; warnings: string[] } | { ok: false; error: string } {
  const status = git(root, ["status", "--porcelain", "--untracked-files=all"])
  if (!status.ok) return { ok: false, error: failure(status, "failed to read trunk status") }
  const changes = classifyTrunkChanges(parseStatus(status.stdout))
  if (changes.blocked.length > 0) {
    return {
      ok: false,
      error: [
        "the main workspace has changes outside roadmap metadata:",
        ...changes.blocked.map((entry) => `  ${entry.code} ${entry.path}`),
        "Commit or stash them, then run finish again. The task branch is untouched.",
      ].join("\n"),
    }
  }
  if (changes.allowed.length === 0) return { ok: true, committed: false, warnings: [] }

  const warnings: string[] = []
  const paths = Array.from(new Set(changes.allowed.flatMap((entry) => [entry.path, ...(entry.from ? [entry.from] : [])])))
  const added = git(root, ["add", "-A", "--", ...paths])
  if (!added.ok) return { ok: false, error: failure(added, "failed to stage roadmap metadata") }
  const staged = git(root, ["diff", "--cached", "--quiet"])
  if (staged.ok) return { ok: true, committed: false, warnings }
  // Metadata only: the branch commit already passed the repo's hooks, and the
  // post-merge verify-roadmap is the authoritative check. Re-running the full
  // hook suite here would execute every feature's tests twice per stage.
  const commit = git(root, ["commit", "--no-verify", "-m", `docs(roadmap): record ${id} stage metadata`])
  if (!commit.ok) return { ok: false, error: failure(commit, "failed to commit roadmap metadata") }
  return { ok: true, committed: true, warnings }
}

/**
 * Finish a task worktree: commit its work, commit roadmap metadata in the trunk,
 * rebase onto the trunk's current HEAD, fast-forward merge, then remove the
 * worktree and branch. A conflict leaves everything in place and returns the
 * conflicted files.
 */
/**
 * Level-A targeted audit: after a merge, run the roadmap verifier scoped to the
 * files that merge changed. It is a cheap early signal, not the final gate —
 * the whole-roadmap audit (level B) still runs after the batch. A failure here
 * means a done feature regressed, so the merge must not be marked done.
 */
function runLevelAAudit(root: string, onto: string, tip: string): { ran: boolean; ok: boolean; files: string[]; output: string } {
  const verifier = path.join(root, "scripts", "verify-roadmap.ts")
  if (!existsSync(verifier)) return { ran: false, ok: true, files: [], output: "" }
  const diff = git(root, ["diff", "--name-only", onto, tip])
  const files = diff.ok ? diff.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : []
  if (files.length === 0) return { ran: false, ok: true, files: [], output: "" }

  const flag = `--changed=${files.join(",")}`
  const proc = Bun.spawnSync(["bun", "run", "scripts/verify-roadmap.ts", flag], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  const decoder = new TextDecoder()
  const output = `${decoder.decode(proc.stdout)}${decoder.decode(proc.stderr)}`.trim()
  return { ran: true, ok: proc.exitCode === 0, files, output }
}

export function finish(input: {
  root: string
  id: string
  message?: string
  /** Commands the stage must pass in the worktree before it may merge. */
  verify?: string[]
}): FinishResult {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const located = locateRoot(input.root)
  if (!located.ok) return { ok: false, error: located.error }
  const root = located.root

  const branch = taskBranch(id)
  const directory = worktreePath(root, id)
  const listed = git(root, ["worktree", "list", "--porcelain"])
  if (!listed.ok) return { ok: false, error: failure(listed, "failed to list worktrees") }
  const entry = taskWorktrees(root, parseWorktreeList(listed.stdout)).find((item) => item.id === id)
  if (!entry) {
    return { ok: false, error: `no worktree for "${id}" (${directory}); start it before finishing` }
  }

  const recorded = baseFor(root, branch)
  const branchNow = currentBranch(root)
  if (recorded && branchNow !== recorded) {
    return {
      ok: false,
      error: `the main workspace is on "${branchNow ?? "detached HEAD"}", but the task was based on "${recorded}". Switch back to "${recorded}" before finishing.`,
    }
  }

  // The human backlog is input, not an output: a stage may append to it, but a
  // delete/rename means it is being archived behind the user's back. Refuse
  // before committing anything.
  const backlogGuard = humanBacklogGuard(directory, recorded ?? branchNow)
  if (!backlogGuard.ok) return backlogGuard

  const warnings: string[] = []
  const status = git(directory, ["status", "--porcelain", "--untracked-files=all"])
  if (!status.ok) return { ok: false, error: failure(status, "failed to read worktree status") }
  let committed = false
  if (status.stdout) {
    const add = git(directory, ["add", "-A"])
    if (!add.ok) return { ok: false, error: failure(add, "failed to stage task work") }
    const message = input.message?.trim() || `task(${id}): apply roadmap stage`
    const commit = git(directory, ["commit", "-m", message])
    if (!commit.ok) return { ok: false, error: failure(commit, "failed to commit task work") }
    committed = true
  }

  if (input.verify && input.verify.length > 0) {
    const verified = runVerify(directory, input.verify)
    if (!verified.ok) return verified
  }

  const preDocs = git(root, ["rev-parse", "HEAD"])
  const preDocsHead = preDocs.ok ? preDocs.stdout.trim() : undefined
  const docs = commitTrunkDocs(root, id)
  if (!docs.ok) return docs
  committed = committed || docs.committed
  warnings.push(...docs.warnings)

  const head = git(root, ["rev-parse", "HEAD"])
  if (!head.ok) return { ok: false, error: failure(head, "failed to resolve trunk HEAD") }
  const onto = head.stdout.trim()

  const rebased = git(directory, ["rebase", onto])
  if (!rebased.ok) {
    const conflicts = conflictsFromOutput(`${rebased.stdout}\n${rebased.stderr}`)
    const abortRebase = git(directory, ["rebase", "--abort"])
    if (!abortRebase.ok) warnings.push(`rebase --abort failed: ${failure(abortRebase, "unknown error")}`)
    // Do not leave a "stage metadata" commit on the trunk for a stage that did
    // not merge: put the metadata back as uncommitted changes so the conductor
    // can finish again once the conflict is resolved.
    if (docs.committed) {
      const reset = git(root, ["reset", "--mixed", preDocsHead ?? "HEAD~1"])
      if (!reset.ok) warnings.push(`metadata commit rollback failed: ${failure(reset, "unknown error")}`)
    }
    return {
      ok: false,
      error: [
        `rebase onto ${onto.slice(0, 12)} failed; resolve the conflict inside ${directory}, then run finish again.`,
        ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : []),
      ].join("\n"),
      conflicts,
    }
  }

  const tipResult = git(directory, ["rev-parse", "HEAD"])
  if (!tipResult.ok) return { ok: false, error: failure(tipResult, "failed to resolve the task branch tip") }
  const tip = tipResult.stdout.trim()

  const merged = git(root, ["merge", "--ff-only", branch])
  if (!merged.ok) {
    return {
      ok: false,
      error: `fast-forward merge of ${branch} failed: ${failure(merged, "git merge failed")}`,
    }
  }

  // Audit #1 — did the merge actually land the branch? This is cheap and
  // deterministic, so it runs on every finish. A failure rolls the trunk back
  // to the pre-merge HEAD and keeps the worktree/branch for a retry.
  const after = git(root, ["rev-parse", "HEAD"])
  const headAfter = after.ok ? after.stdout.trim() : ""
  const ancestor = git(root, ["merge-base", "--is-ancestor", tip, "HEAD"]).ok
  const treeEqual = git(root, ["diff", "--quiet", tip, "HEAD"]).ok
  const dirty = git(root, ["status", "--porcelain", "--untracked-files=all"])
  const trunkDirty = dirty.ok ? parseStatus(dirty.stdout).map((entry) => entry.path) : []
  const audit = evaluateMergeAudit({
    head: headAfter,
    branchTip: tip,
    ancestor,
    treeEqual,
    trunkDirty: dirty.ok ? trunkDirty : [`status failed: ${failure(dirty, "unknown error")}`],
  })
  if (!audit.ok) {
    // If the status itself is unreadable we cannot tell whether `reset --hard`
    // would destroy user work; never risk it.
    if (!dirty.ok) {
      return {
        ok: false,
        error: [
          "post-merge audit failed because the trunk status could not be read.",
          "Automatic rollback was skipped to avoid destroying uncommitted work; inspect the trunk manually.",
          ...audit.checks.filter((check) => !check.ok).map((check) => `- ${check.name}${check.detail ? `: ${check.detail}` : ""}`),
          "The worktree and branch were kept.",
        ].join("\n"),
        merged: true,
        rolledBack: false,
        audit,
      }
    }

    // Preserve uncommitted trunk edits before the rollback — they are exactly
    // what the dirty-trunk check detected, and `reset --hard` would destroy
    // them. The stash is popped after the merge is undone. Only a NEWLY created
    // stash is popped: `stash push` exits 0 with no changes, and popping then
    // would apply some unrelated older stash.
    let stash: string | undefined
    if (trunkDirty.length > 0) {
      const stashBefore = git(root, ["rev-parse", "--verify", "--quiet", "refs/stash"])
      const stashed = git(root, ["stash", "push", "-u", "-m", `nocowboy: trunk edits during ${id} finish`])
      const stashAfter = git(root, ["rev-parse", "--verify", "--quiet", "refs/stash"])
      const created = stashed.ok && stashAfter.ok && stashAfter.stdout !== (stashBefore.ok ? stashBefore.stdout : "")
      if (!created) {
        return {
          ok: false,
          error: [
            "post-merge audit failed and the uncommitted trunk edits could not be preserved in a stash.",
            "Automatic rollback was skipped to avoid data loss; inspect the trunk manually.",
            ...audit.checks.filter((check) => !check.ok).map((check) => `- ${check.name}${check.detail ? `: ${check.detail}` : ""}`),
            "The worktree and branch were kept.",
          ].join("\n"),
          merged: true,
          rolledBack: false,
          audit,
        }
      }
      stash = stashAfter.stdout
    }

    const reset = git(root, ["reset", "--hard", onto])
    if (!reset.ok) warnings.push(`trunk rollback failed: ${failure(reset, "unknown error")}`)
    const uncommit =
      reset.ok && docs.committed && preDocsHead
        ? git(root, ["reset", "--mixed", preDocsHead])
        : undefined
    if (uncommit && !uncommit.ok) warnings.push(`metadata commit rollback failed: ${failure(uncommit, "unknown error")}`)
    if (stash) {
      const popped = git(root, ["stash", "pop"])
      if (!popped.ok) warnings.push(`trunk edits preserved in stash ${stash}; pop failed: ${failure(popped, "git stash pop failed")}`)
    }

    const rolledBack = reset.ok && (!docs.committed || uncommit?.ok === true)
    const preserved = stash ? (rolledBack ? ` Uncommitted trunk edits were preserved (stash ${stash.slice(0, 12)}).` : ` Uncommitted trunk edits remain in stash ${stash.slice(0, 12)}.`) : ""
    const uncommitted = rolledBack && docs.committed ? " The stage-metadata commit was uncommitted." : ""
    return {
      ok: false,
      error: [
        rolledBack
          ? "post-merge audit failed; the trunk was rolled back to the pre-merge commit." + uncommitted + preserved
          : "post-merge audit failed and the automatic rollback did not complete; inspect the trunk before continuing." + preserved,
        ...audit.checks.filter((check) => !check.ok).map((check) => `- ${check.name}${check.detail ? `: ${check.detail}` : ""}`),
        "The worktree and branch were kept; investigate before finishing again.",
      ].join("\n"),
      merged: true,
      rolledBack,
      audit,
    }
  }

  // The merge landed, so implementation is finished — but audit #2 has not
  // accepted it. `finish` therefore writes `in_review`, never `done`: the item
  // must stay countable and auditable, and the audit is the only thing that may
  // promote it to Completed. Downgrading a `done` written by the worker is
  // intentional: the worker does not get to decide that the audit passed.
  //
  // This happens BEFORE the level-A verifier: that verifier rejects an active
  // `done` without a passing review, and the worker's branch may have written
  // exactly that. Marking review first makes the merge auditable instead of
  // failing on its own status.
  const roadmapPath = path.join(root, "docs", "roadmap.json")
  const reviewed = existsSync(roadmapPath) ? markFeatureInReview(root, id) : undefined
  if (reviewed && !reviewed.ok) {
    warnings.push(`roadmap review status failed: ${reviewed.error ?? "unknown error"}`)
  }

  // Level A: a cheap early signal that this merge regressed a done feature. It
  // is not the final gate (level B, whole-roadmap, runs after the batch), but a
  // regression must not silently pass into the next item — so a failure fails
  // the finish (the merge stays, the item is not marked done).
  const levelA = runLevelAAudit(root, onto, tip)
  if (!levelA.ok) {
    return {
      ok: false,
      merged: true,
      error: [
        "level-A audit failed: this merge regressed a done feature.",
        `changed files: ${levelA.files.join(", ")}`,
        "",
        "--- level-A output (tail) ---",
        levelA.output.slice(-2000),
      ].join("\n"),
      audit,
    }
  }

  // Archive other terminal features as before (this item is in review, so it is
  // not one of them). The merge audit above already passed, and this commit is
  // roadmap metadata, not stage work.
  const archived = existsSync(roadmapPath) ? archiveTerminalFeatures(root) : undefined
  if (archived && !archived.ok) {
    warnings.push(`roadmap archive failed: ${archived.error ?? "unknown error"}`)
  } else if (archived) {
    warnings.push(...archived.warnings)
  }

  if ((reviewed?.changed ?? false) || (archived?.moved ?? 0) > 0) {
    const paths = [
      "docs/roadmap.json",
      ...(existsSync(path.join(root, "docs", "roadmap-finished.json")) ? ["docs/roadmap-finished.json"] : []),
      ...(existsSync(path.join(root, "docs", "backlog")) ? ["docs/backlog"] : []),
    ]
    const add = git(root, ["add", "--", ...paths])
    const commit = add.ok
      ? git(root, [
          "commit",
          "--no-verify",
          "-m",
          `docs(roadmap): ${archived && archived.moved > 0 ? `archive ${archived.moved} finished feature(s); ` : ""}move ${id} to review`,
        ])
      : add
    if (!commit.ok) warnings.push(`could not commit the roadmap review status: ${failure(commit, "git commit failed")}`)
  }

  // Cleanup: the merge is correct, so a cleanup failure is a warning — never a
  // reason to hide a successful merge or skip the branch delete.
  const removed = git(root, ["worktree", "remove", "--force", directory])
  if (!removed.ok) warnings.push(`worktree remove failed: ${failure(removed, "git failed")}`)
  const deleted = git(root, ["branch", "-d", branch])
  if (!deleted.ok) warnings.push(`branch delete failed: ${failure(deleted, "git failed")}`)
  if (branchExists(root, branch)) warnings.push(`branch ${branch} still exists after cleanup`)
  const remaining = git(root, ["worktree", "list", "--porcelain"])
  if (remaining.ok && taskWorktrees(root, parseWorktreeList(remaining.stdout)).some((item) => item.id === id)) {
    warnings.push(`worktree for ${id} is still registered after cleanup`)
  }

  return {
    ok: true,
    info: { id, directory, branch },
    sha: headAfter,
    committed,
    warnings,
    audit,
  }
}

export function abort(input: { root: string; id: string }): AbortResult {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const located = locateRoot(input.root)
  if (!located.ok) return { ok: false, error: located.error }
  const root = located.root
  const info: TaskWorktreeInfo = { id, directory: worktreePath(root, id), branch: taskBranch(id) }
  const warnings: string[] = []
  const listed = git(root, ["worktree", "list", "--porcelain"])
  const registered = listed.ok
    ? taskWorktrees(root, parseWorktreeList(listed.stdout)).some((item) => item.id === id)
    : true
  if (!registered && existsSync(info.directory)) {
    // Crash between mkdir and `git worktree add` leaves a directory git does
    // not know about; `worktree remove` cannot clean it, so remove it directly.
    rmSync(info.directory, { recursive: true, force: true })
  }
  for (const step of planAbort({ root, id })) {
    const result = git(root, step.args)
    if (result.ok) continue
    // A worktree that was never created and a branch that never existed are
    // already the desired state; anything else is reported.
    if (/not a working tree|No such file or directory|not found/i.test(`${result.stdout}\n${result.stderr}`)) continue
    if (step.args[0] === "branch" && /branch .* not found/i.test(`${result.stdout}\n${result.stderr}`)) continue
    warnings.push(`${step.description}: ${failure(result, "git failed")}`)
  }
  return { ok: true, info, warnings }
}

export function status(input: { root: string }): { ok: true; items: TaskWorktreeInfo[] } | { ok: false; error: string } {
  const located = locateRoot(input.root)
  if (!located.ok) return { ok: false, error: located.error }
  const root = located.root
  const listed = git(root, ["worktree", "list", "--porcelain"])
  if (!listed.ok) return { ok: false, error: failure(listed, "failed to list worktrees") }
  return {
    ok: true,
    items: taskWorktrees(root, parseWorktreeList(listed.stdout)).map((item) => ({
      ...item,
      base: baseFor(root, item.branch),
    })),
  }
}

/** Idempotent alias used by the harness before it resumes a roadmap stage. */
export function ensure(input: { root: string; id: string; base?: string }): StartResult {
  return start(input)
}
