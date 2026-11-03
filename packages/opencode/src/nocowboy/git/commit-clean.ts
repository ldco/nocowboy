/**
 * One-click "commit clean": stage the whole working tree, write a commit
 * message, commit, and report the short SHA. Afterwards the tree is clean —
 * that is what the name promises.
 *
 * Deliberate limits:
 *  - nothing is deleted: no `git clean`, no `git reset --hard`; an untracked
 *    file either goes into the commit or (when sensitive) blocks it;
 *  - hooks run (`git commit` without `--no-verify`), so the repo's own
 *    pre-commit quality gates and gitleaks still decide;
 *  - a suspicious credential file (`.env`, private keys) refuses the commit and
 *    unstages what this call staged, because one click must not publish a secret.
 */

import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "commit-clean" })

export type CommitCleanResult = {
  ok: boolean
  /** Nothing was committed because the tree was already clean. */
  clean?: boolean
  message: string
  sha?: string
  subject?: string
  files?: number
  /**
   * True when the model did not return a usable message and the subject/body
   * was derived from the staged paths. The commit is still safe; the caller
   * should say that the description is a fallback, not a model analysis.
   */
  fallback?: boolean
}

export type GitRun = { code: number; out: string; err: string }

/**
 * Async on purpose: `git commit` runs the repository hooks (quality ratchet,
 * gitleaks), which can take minutes. A synchronous spawn would block the whole
 * server worker — SSE, other sessions and Stop included.
 */
async function run(args: string[], cwd: string): Promise<GitRun> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code: code ?? 1, out, err }
}

const SENSITIVE_NAMES = new Set(["id_rsa", "id_ed25519", "credentials.json", "secrets.json"])

/** `.env` and its variants, but not the committed templates. */
export function isSensitivePath(filePath: string): boolean {
  const name = (filePath.split("/").pop() ?? filePath).toLowerCase()
  if (name === ".env") return true
  if (name.startsWith(".env.")) return !/\.(example|sample|template|dist)$/.test(name)
  if (/\.(pem|key|p12|pfx)$/.test(name)) return true
  return SENSITIVE_NAMES.has(name)
}

/**
 * A path-derived summary used only when the model is unreachable or returns a
 * low-information message. It must never be the whole message "chore: update
 * 65 files": the subject names the areas, and the body lists the paths.
 */
function areaLabel(file: string): string {
  const lower = file.toLowerCase()
  if (lower.startsWith("docs/") || lower.endsWith(".md")) return "docs"
  if (/\.(test|spec)\./.test(lower) || lower.includes("/test/") || lower.startsWith("test/")) return "tests"
  if (lower.startsWith("packages/")) {
    const pkg = file.split("/")[1] ?? "packages"
    if (lower.includes("/cli/cmd/tui/") || lower.includes("/components/")) return `${pkg} tui`
    if (lower.includes("/roadmap/") || lower.includes("/autopilot/")) return `${pkg} roadmap`
    return pkg
  }
  if (
    lower.startsWith("scripts/") ||
    lower.startsWith("packaging/") ||
    lower.startsWith(".husky/") ||
    lower.startsWith(".nocowboy/") ||
    lower === "package.json" ||
    lower === "tsconfig.json"
  ) {
    return "tooling"
  }
  return file.split("/")[0] || "root"
}

function areaCounts(files: string[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>()
  for (const file of files) {
    const label = areaLabel(file)
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function deterministicMessage(files: string[]): string {
  const areas = areaCounts(files)
  const only = areas.length === 1 ? areas[0]!.label : undefined
  const subject =
    only === "docs"
      ? "docs: refresh documentation"
      : only === "tests"
        ? "test: refresh test coverage"
        : areas.length === 1
          ? `chore: refresh ${only}`
          : `chore: refresh ${areas
              .slice(0, 3)
              .map((area) => area.label)
              .join(", ")}${areas.length > 3 ? " and more" : ""}`

  const shown = files.slice(0, 20)
  const rest = files.length > shown.length ? [`  ... and ${files.length - shown.length} more`] : []
  return [
    subject,
    "",
    "Summary derived from the staged paths because the model did not produce a usable message.",
    "",
    "Areas:",
    ...areas.map((area) => `- ${area.label}: ${area.count} file${area.count === 1 ? "" : "s"}`),
    "",
    "Changed paths:",
    ...shown.map((file) => `  ${file}`),
    ...rest,
  ].join("\n")
}

/**
 * A model can return something syntactically conventional but useless. Reject
 * it so the caller falls back to `deterministicMessage` instead of putting
 * "chore: update 65 files" into history.
 */
export function isLowQuality(message: string, fileCount: number): boolean {
  const trimmed = message.trim()
  if (!trimmed) return true
  const subject = trimmed.split("\n")[0]!.trim()
  if (/^(chore|docs|test)(\([^)]*\))?: (update|refresh|change) \d+ files?\.?$/i.test(subject)) return true
  // A multi-file change without a body is a file list, not an analysis.
  return fileCount > 3 && !trimmed.includes("\n\n")
}

/**
 * The message generator pulls in the provider/LLM layer, which imports the
 * session services that import this module. A static import therefore creates a
 * module cycle (`Cannot access 'defaultLayer' before initialization` when the
 * server worker boots). Resolving it lazily at call time breaks the cycle and
 * keeps the TUI worker startable.
 */
async function defaultGenerate(root: string): Promise<string> {
  const { generateCommitMessage } = await import("@/nocowboy/commit-message")
  return (await generateCommitMessage({ path: root })).message
}

function failure(step: string, result: GitRun): string {
  const detail = (result.err || result.out).trim().split("\n").slice(-4).join("\n")
  return `${step} failed${detail ? `:\n${detail}` : ""}`
}

/**
 * Commit everything. `deps.generate` exists so tests can prove the flow without
 * a provider; the real call goes through the existing commit-message generator.
 */
export async function commitWorkingTree(
  root: string,
  deps: { generate?: (root: string) => Promise<string> } = {},
): Promise<CommitCleanResult> {
  // A conflict marker is not a change to commit: `git add -A` would mark the
  // unresolved file as resolved and bake `<<<<<<<` into history.
  const unmerged = await run(["diff", "--name-only", "--diff-filter=U"], root)
  if (unmerged.code === 0 && unmerged.out.trim()) {
    return {
      ok: false,
      message: `Unresolved merge conflicts — resolve them first: ${unmerged.out.trim().split("\n").join(", ")}`,
    }
  }

  // Remember what the human had already staged, so a sensitive-file refusal
  // unstages only what this click added.
  const before = await run(["diff", "--cached", "--name-only", "-z"], root)
  const preStaged = new Set(before.out.split("\0").filter(Boolean))

  const add = await run(["add", "-A"], root)
  if (add.code !== 0) return { ok: false, message: failure("git add", add) }

  const staged = await run(["diff", "--cached", "--name-only", "-z"], root)
  if (staged.code !== 0) return { ok: false, message: failure("git diff", staged) }
  const files = staged.out.split("\0").filter(Boolean)
  if (files.length === 0) {
    return { ok: true, clean: true, message: "Nothing to commit — the working tree is already clean." }
  }

  const blocked = files.filter(isSensitivePath)
  if (blocked.length > 0) {
    // Remove exactly what this click staged; the human's own `git add` stays.
    const addedByThisClick = files.filter((file) => !preStaged.has(file))
    if (addedByThisClick.length > 0) await run(["reset", "--", ...addedByThisClick], root)
    return {
      ok: false,
      message: `Refusing to commit sensitive files: ${blocked.join(", ")}. Nothing was committed${
        addedByThisClick.length > 0 ? "; the files this click staged were unstaged" : ""
      }.`,
    }
  }

  let message = ""
  let fallback = false
  let generationError = ""
  try {
    message = (await (deps.generate?.(root) ?? defaultGenerate(root))).trim()
    if (isLowQuality(message, files.length)) {
      generationError = `low-information message: ${message.split("\n")[0] ?? message}`
      message = ""
    }
  } catch (error) {
    generationError = error instanceof Error ? error.message : String(error)
    message = ""
  }
  if (!message) {
    fallback = true
    message = deterministicMessage(files)
    log.warn("using a path-derived commit message", { error: generationError, files: files.length })
  }

  const commit = await run(["commit", "-m", message], root)
  if (commit.code !== 0) return { ok: false, message: failure("git commit", commit) }

  const sha = await run(["rev-parse", "--short", "HEAD"], root)
  const subject = message.split("\n")[0] ?? message
  const short = sha.code === 0 ? sha.out.trim() : ""
  const note = fallback
    ? " The model did not return a usable message; the subject and body are a path-derived summary."
    : ""
  return {
    ok: true,
    sha: short,
    subject,
    files: files.length,
    fallback,
    message: short
      ? `Committed ${short} — ${subject} (${files.length} file${files.length === 1 ? "" : "s"}).${note}`
      : `Committed — ${subject} (${files.length} file${files.length === 1 ? "" : "s"}).${note}`,
  }
}
