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

export type CommitCleanResult = {
  ok: boolean
  /** Nothing was committed because the tree was already clean. */
  clean?: boolean
  message: string
  sha?: string
  subject?: string
  files?: number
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
 * Message used when the model cannot be reached. Conventional enough to be
 * useful, honest about being generic, and deterministic so tests can pin it.
 */
export function deterministicMessage(files: string[]): string {
  const every = (test: (file: string) => boolean) => files.length > 0 && files.every(test)
  const type = every((file) => file.startsWith("docs/"))
    ? "docs"
    : every((file) => file.startsWith("test/") || file.includes(".test.") || file.includes(".spec."))
      ? "test"
      : "chore"
  const shown = files.slice(0, 5).join(", ")
  const rest = files.length > 5 ? `, +${files.length - 5} more` : ""
  return `${type}: update ${files.length} file${files.length === 1 ? "" : "s"}\n\n${shown}${rest}`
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

  let message: string
  try {
    message = await (deps.generate?.(root) ?? defaultGenerate(root))
  } catch {
    message = deterministicMessage(files)
  }
  message = message.trim()
  if (!message) message = deterministicMessage(files)

  const commit = await run(["commit", "-m", message], root)
  if (commit.code !== 0) return { ok: false, message: failure("git commit", commit) }

  const sha = await run(["rev-parse", "--short", "HEAD"], root)
  const subject = message.split("\n")[0] ?? message
  const short = sha.code === 0 ? sha.out.trim() : ""
  return {
    ok: true,
    sha: short,
    subject,
    files: files.length,
    message: short
      ? `Committed ${short} — ${subject} (${files.length} file${files.length === 1 ? "" : "s"})`
      : `Committed — ${subject} (${files.length} file${files.length === 1 ? "" : "s"})`,
  }
}
