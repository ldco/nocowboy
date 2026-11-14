//
// nocowboy_change — the roadmap's generated views must move with its JSON.
//
// Audit/finish commit `docs/roadmap.json` and `docs/roadmap-finished.json`, but
// ROADMAP.md / CHANGELOG.md / BACKLOG.md are generated from them by the project
// (`scripts/generate-docs.ts`). Without this step PM4's views lagged a whole
// audit: seven promoted features still appeared as pending until a human ran
// the generator. Run the project's own generator before the metadata commit,
// best-effort: a broken generator must not lose the audit result.
//
// A project may also declare ONE extra generator in `nocowboy.json`
// (`roadmap.metadata_generate`) for docs the harness does not know about
// (PM4's `docs:generate` writes docs/README.md and public/llms.txt). It runs
// first, and its output rides the same metadata commit — but only if the
// produced paths are declared in `roadmap.metadata_paths`, otherwise the drift
// gate still refuses them (ADR-018).
//
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

export interface DocsRegenResult {
  ok: boolean
  ran: boolean
  error?: string
}

function declaredGenerator(root: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }
    for (const name of ["roadmap:generate", "generate-docs"]) {
      if (typeof pkg.scripts?.[name] === "string") return name
    }
  } catch {
    // No package.json is normal in a minimal fixture; fall back to the file.
  }
  return undefined
}

/** Split a configured command on whitespace (quoted arguments are not interpreted). */
function argvOf(command: string): string[] {
  return command
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

function runGenerator(root: string, argv: string[]): string | undefined {
  const run = Bun.spawnSync(argv, { killSignal: "SIGKILL",
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
  })
  if (run.exitCode === 0) return undefined
  const stderr = new TextDecoder().decode(run.stderr).trim()
  const stdout = new TextDecoder().decode(run.stdout).trim()
  return (stderr || stdout || `exit ${run.exitCode}`).slice(0, 500)
}

/**
 * Run the declared generator and the project's own roadmap generator, in that
 * order, best-effort. `extra` is the raw `roadmap.metadata_generate` command.
 */
export function regenerateRoadmapDocs(root: string, extra?: string): DocsRegenResult {
  const commands: string[][] = []
  const extraArgv = extra ? argvOf(extra) : []
  if (extraArgv.length > 0) commands.push(extraArgv)

  const declared = declaredGenerator(root)
  const script = path.join(root, "scripts", "generate-docs.ts")
  const builtin = declared ? ["bun", "run", declared] : existsSync(script) ? ["bun", "run", script] : undefined
  if (builtin && builtin.join(" ") !== extraArgv.join(" ")) commands.push(builtin)
  if (commands.length === 0) return { ok: true, ran: false }

  const failures: string[] = []
  for (const argv of commands) {
    const failure = runGenerator(root, argv)
    if (failure) failures.push(`${argv.join(" ")}: ${failure}`)
  }
  if (failures.length === 0) return { ok: true, ran: true }
  return { ok: false, ran: true, error: failures.join("; ").slice(0, 500) }
}
