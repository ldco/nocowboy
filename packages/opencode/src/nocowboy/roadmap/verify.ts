/**
 * The proof gate for roadmap work.
 *
 * "Done" is only meaningful when there is something runnable that can fail.
 * The audit's promotion step and the worktree finish must therefore refuse a
 * ticket with no verify directive: promoting it would be a false positive
 * (the 2026-11-06 audit promoted four merged items with an empty verify list).
 *
 * Both schemas are accepted because the roadmap in the wild carries both:
 *   - `{ type: "file" | "grep" | "test" | "typecheck" | "cmd" | "agent" |
 *       "overseer" | "reviewer", ... }` (NoCowboy roadmap schema)
 *   - a plain command string (legacy / story schema).
 *
 * Package-boundary rule for `{ type: "test" }`: verify directives are executed
 * with the repository root as cwd, but the root `bunfig.toml` points bun's test
 * scanner at a non-existent `do-not-run-tests-from-root` directory, so a raw
 * `bun test <path>` exits 1 without running a single test (completion-audit reopened
 * six features for exactly that). A test path under a workspace package is
 * therefore compiled to run from the package root:
 *   packages/opencode/test/x.test.ts
 *     -> cd 'packages/opencode' && bun test 'test/x.test.ts'
 * The package root is derived by layout alone (`<workspaceDir>/<pkg>/...`),
 * not by looking for a package.json on disk.
 *
 * Pure: no filesystem, no engine.
 */

const RUNNABLE_VERIFY_TYPES = new Set([
  "file",
  "grep",
  "test",
  "typecheck",
  "cmd",
  "agent",
  "overseer",
  "reviewer",
])

/** Count the runnable proofs a feature declares. */
export function runnableVerifyCount(feature: unknown): number {
  if (!feature || typeof feature !== "object") return 0
  const verify = (feature as { verify?: unknown }).verify
  if (!Array.isArray(verify)) return 0
  let count = 0
  for (const directive of verify) {
    if (typeof directive === "string") {
      if (directive.trim().length > 0) count += 1
      continue
    }
    if (!directive || typeof directive !== "object") continue
    const type = (directive as { type?: unknown }).type
    if (typeof type === "string" && RUNNABLE_VERIFY_TYPES.has(type)) count += 1
  }
  return count
}

/** True when at least one proof can actually run. */
export function hasRunnableVerify(feature: unknown): boolean {
  return runnableVerifyCount(feature) > 0
}

/** A shell command compiled from one roadmap verify directive. */
interface CompiledVerify {
  /** The directive that produced the command, for error messages. */
  source: string
  cmd: string
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Workspace directories whose one-segment children are packages. */
const DEFAULT_WORKSPACE_DIRS = ["packages"] as const

interface PackageTarget {
  /** Repo-root-relative package root, e.g. `packages/opencode`. */
  root: string
  /** Test path relative to that root, e.g. `test/nocowboy/roadmap/verify.test.ts`. */
  relative: string
}

function normalize(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "")
}

/**
 * Locate the workspace package that owns `file` from the path layout alone:
 * a file under `<workspaceDir>/<pkg>/...` belongs to `<workspaceDir>/<pkg>`.
 * A repo-root file, an absolute path, or the workspace directory itself has no
 * package boundary and returns `undefined` (the caller keeps the root-relative
 * form). Purity is the contract — the nearest `package.json` is not read.
 */
function packageTarget(file: string, workspaceDirs: readonly string[]): PackageTarget | undefined {
  const path = normalize(file)
  let best: PackageTarget | undefined
  for (const dir of workspaceDirs) {
    const base = normalize(dir)
    if (!base || !path.startsWith(`${base}/`)) continue
    const rest = path.slice(base.length + 1)
    const slash = rest.indexOf("/")
    // `slash <= 0` means the path names the workspace dir or a bare package
    // directory, not a file inside a package: no boundary to switch to.
    if (slash <= 0) continue
    const candidate = { root: `${base}/${rest.slice(0, slash)}`, relative: rest.slice(slash + 1) }
    if (!best || candidate.root.length > best.root.length) best = candidate
  }
  return best
}

/**
 * Compile a feature's `verify` directives into shell commands that `finish` can
 * run on the rebased tree.
 *
 * The roadmap carries both shapes (see the module comment). An empty list, an
 * unknown type or a directive missing its target is a refusal, not a silent
 * pass: a merge whose feature cannot be verified is exactly the false positive
 * this gate exists to stop.
 */
export function compileVerify(
  feature: unknown,
  workspaceDirs: readonly string[] = DEFAULT_WORKSPACE_DIRS,
): { ok: true; commands: CompiledVerify[] } | { ok: false; error: string } {
  const fallback = (value: unknown, problem: string) => {
    const id = value && typeof value === "object" ? (value as { id?: unknown }).id : undefined
    const name = typeof id === "string" && id ? `"${id}"` : "this feature"
    return {
      ok: false as const,
      error: `${name} ${problem}; add at least the project build+test to its "verify" in docs/roadmap.json before finishing.`,
    }
  }
  if (!feature || typeof feature !== "object") return fallback(feature, "has no verify directives")
  const verify = (feature as { verify?: unknown }).verify
  if (!Array.isArray(verify)) return fallback(feature, "has no verify directives (verify is not an array)")
  const commands: CompiledVerify[] = []
  for (const [index, directive] of verify.entries()) {
    const at = `verify[${index}]`
    if (typeof directive === "string") {
      const command = directive.trim()
      if (command) commands.push({ source: `string:${index}`, cmd: command })
      continue
    }
    if (!directive || typeof directive !== "object") {
      return { ok: false, error: `${at} is neither a command string nor a directive object` }
    }
    const value = directive as { type?: unknown; path?: unknown; pattern?: unknown; command?: unknown }
    const type = typeof value.type === "string" ? value.type : undefined
    const file = typeof value.path === "string" ? value.path : undefined
    if (!type) return { ok: false, error: `${at} has no directive type` }
    if (!RUNNABLE_VERIFY_TYPES.has(type)) return { ok: false, error: `${at} has unknown type "${type}"` }
    switch (type) {
      case "file": {
        if (!file) return { ok: false, error: `${at} ("file") requires a path` }
        commands.push({ source: `${type}:${file}`, cmd: `test -f ${shellQuote(file)}` })
        break
      }
      case "grep": {
        const pattern = typeof value.pattern === "string" ? value.pattern : undefined
        if (!file || !pattern) return { ok: false, error: `${at} ("grep") requires a path and a pattern` }
        commands.push({ source: `${type}:${file}`, cmd: `grep -q -e ${shellQuote(pattern)} ${shellQuote(file)}` })
        break
      }
      case "test": {
        if (!file) return { ok: false, error: `${at} ("test") requires a path` }
        const target = packageTarget(file, workspaceDirs)
        commands.push({
          source: `${type}:${file}`,
          // From the package root the test path resolves and the package's own
          // bunfig applies; from the repo root the root bunfig guard makes bun
          // exit 1 without scanning (completion-audit, 2026-11-09).
          cmd: target
            ? `cd ${shellQuote(target.root)} && bun test ${shellQuote(target.relative)}`
            : `bun test ${shellQuote(file)}`,
        })
        break
      }
      case "typecheck":
        commands.push({ source: "typecheck", cmd: "bun run typecheck" })
        break
      case "cmd": {
        const command = typeof value.command === "string" ? value.command.trim() : file?.trim()
        if (!command) return { ok: false, error: `${at} ("cmd") requires a command` }
        commands.push({ source: `cmd:${command}`, cmd: command })
        break
      }
      default:
        // `agent`, `overseer` and `reviewer` describe an attestation workflow that
        // finish cannot reproduce; refusing is fail-closed, never a silent pass.
        return { ok: false, error: `${at} ("${type}") cannot run in worktree finish; replace it with file/grep/test/typecheck/cmd` }
    }
  }
  if (commands.length === 0) return { ok: false, error: "the feature has no runnable verify directives" }
  return { ok: true, commands }
}
