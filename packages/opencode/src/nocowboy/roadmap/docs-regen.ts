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

/** Run the project's doc generator when it ships one (script or conventional file). */
export function regenerateRoadmapDocs(root: string): DocsRegenResult {
  const declared = declaredGenerator(root)
  const script = path.join(root, "scripts", "generate-docs.ts")
  if (!declared && !existsSync(script)) return { ok: true, ran: false }
  const command = declared ? ["bun", "run", declared] : ["bun", "run", script]
  const run = Bun.spawnSync(command, {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
  })
  if (run.exitCode === 0) return { ok: true, ran: true }
  const stderr = new TextDecoder().decode(run.stderr).trim()
  const stdout = new TextDecoder().decode(run.stdout).trim()
  const detail = stderr || stdout || `exit ${run.exitCode}`
  return { ok: false, ran: true, error: detail.slice(0, 500) }
}
