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

/**
 * Compile a feature's `verify` directives into shell commands that `finish` can
 * run on the rebased tree.
 *
 * The roadmap carries both shapes (see the module comment). An empty list, an
 * unknown type or a directive missing its target is a refusal, not a silent
 * pass: a merge whose feature cannot be verified is exactly the false positive
 * this gate exists to stop.
 */
export function compileVerify(feature: unknown): { ok: true; commands: CompiledVerify[] } | { ok: false; error: string } {
  if (!feature || typeof feature !== "object") {
    return { ok: false, error: "the feature has no verify directives" }
  }
  const verify = (feature as { verify?: unknown }).verify
  if (!Array.isArray(verify)) return { ok: false, error: "the feature has no verify directives (verify is not an array)" }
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
        commands.push({ source: `${type}:${file}`, cmd: `bun test ${shellQuote(file)}` })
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
