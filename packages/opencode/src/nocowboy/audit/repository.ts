/**
 * Git topology for baseline authority.
 *
 * A linked worktree is a full checkout of the same repository under
 * `.nocowboy/worktrees/<id>`. It contains only tracked files: ignored sources
 * (the `packaging/mcp-servers/**` tree is the reference case) are absent. A
 * baseline scanned there describes a different tree than the trunk, so the
 * audit baseline command must refuse it — otherwise `--update`/`--prune`
 * produce a baseline that fails in the trunk right after the merge.
 *
 * The trunk is derived from the shared git directory, not from the current
 * toplevel: `--git-common-dir` points at `<trunk>/.git` from every worktree,
 * while `--show-toplevel` names the worktree itself. A plain directory that is
 * not a git checkout (temporary test roots, an exported source archive) has no
 * worktree to be confused with, so it is allowed.
 *
 * Pure except for the git runner and the filesystem probe.
 */

import { existsSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { LANGUAGE_CAPABILITIES, isAuditScopePath } from "./capability"

interface GitResult {
  ok: boolean
  output: string
}

/** Injectable git command runner (args, cwd). */
export type GitRunner = (args: readonly string[], cwd: string) => GitResult

/** Default runner: no shell, stderr ignored, a failure is not fatal. */
export const defaultGitRunner: GitRunner = (args, cwd) => {
  const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd, stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return { ok: false, output: "" }
  return { ok: true, output: new TextDecoder().decode(result.stdout) }
}

export interface RepositoryAuthority {
  /** Absolute project root the command was asked to scan. */
  root: string
  /** `git rev-parse --show-toplevel`, when the root is a git checkout. */
  gitRoot?: string
  /** Main worktree (the trunk), when it can be derived from the common git dir. */
  trunk?: string
  /** True when `root` belongs to a linked worktree rather than the trunk. */
  linkedWorktree: boolean
  /** Source roots present in the trunk but absent from `root`. */
  untrackedRoots: string[]
}

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function sourceRoot(path: string): string {
  const segments = path.split("/")
  if (segments[0] === "packaging" && segments.length > 2) return `${segments[0]}/${segments[1]}`
  return segments[0] ?? path
}

/**
 * Source roots that live in the trunk but not in `root`: ignored or untracked
 * files (a linked worktree never checks them out). This is what the refusal
 * message names so the operator understands which findings the scan cannot see.
 */
export function listInvisibleSourceRoots(
  trunk: string,
  root: string,
  git: GitRunner = defaultGitRunner,
): string[] {
  const pathspecs = [...new Set(LANGUAGE_CAPABILITIES.map((entry) => `*.${entry.extension}`))]
  const roots = new Set<string>()
  for (const args of [
    ["ls-files", "--others", "--exclude-standard", "--", ...pathspecs],
    ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ...pathspecs],
  ]) {
    const result = git(args, trunk)
    if (!result.ok) continue
    for (const line of result.output.split("\n")) {
      const path = line.trim()
      if (!path || !isAuditScopePath(path)) continue
      if (existsSync(join(root, path))) continue
      roots.add(sourceRoot(path))
      if (roots.size >= 12) break
    }
  }
  return [...roots].sort()
}

/** Resolve the git topology of a project root without writing anything. */
export function resolveRepositoryAuthority(
  root: string,
  git: GitRunner = defaultGitRunner,
): RepositoryAuthority {
  const absoluteRoot = canonical(resolve(root))
  const toplevel = git(["rev-parse", "--show-toplevel"], absoluteRoot)
  if (!toplevel.ok || toplevel.output.trim() === "") {
    return { root: absoluteRoot, linkedWorktree: false, untrackedRoots: [] }
  }
  const gitRoot = canonical(toplevel.output.trim())
  const common = git(["rev-parse", "--git-common-dir"], absoluteRoot)
  const commonRaw = common.ok ? common.output.trim() : ""
  const commonDir =
    commonRaw === ""
      ? undefined
      : canonical(isAbsolute(commonRaw) ? commonRaw : resolve(absoluteRoot, commonRaw))
  const trunk = commonDir && basename(commonDir) === ".git" ? canonical(dirname(commonDir)) : undefined
  const linkedWorktree = trunk !== undefined && canonical(gitRoot) !== trunk
  return {
    root: absoluteRoot,
    gitRoot,
    ...(trunk ? { trunk } : {}),
    linkedWorktree,
    untrackedRoots: trunk ? listInvisibleSourceRoots(trunk, absoluteRoot, git) : [],
  }
}
