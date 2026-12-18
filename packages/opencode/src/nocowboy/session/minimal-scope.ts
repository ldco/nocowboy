/**
 * Minimal context scope for point edits (T1).
 *
 * A point edit ("fix the styles of one element") should not pay for scanning
 * the whole repository before finding the target file. `--scope minimal` turns
 * on a narrow context: the agent is told to work only with the target file
 * named in the prompt, and repository-scanning tools are denied at the session
 * permission boundary.
 *
 * The mode is for single-file T1 work only. Full-feature runs (the whole
 * roadmap, review/audit commands and other T2+ targets) need exploration and
 * keep the default scope; `resolveRunScope` reports that refusal explicitly.
 *
 * This module is pure so the flag matrix, ruleset and instruction text are
 * unit-testable without booting a server.
 */

import type { Permission } from "@/permission"

export type RunScope = "default" | "minimal"

/** Normalize a `--scope` value; only `minimal` turns the mode on. */
export function parseRunScope(value: string | undefined): RunScope {
  return value === "minimal" ? "minimal" : "default"
}

/**
 * Resolve the effective scope for a run.
 *
 * Minimal context applies to a plain prompt (no command) and a bounded
 * `/autopilot <scope>` goal. The whole roadmap (`/roadmap`) and other built-in
 * commands are full-feature work (T2+) and always run with the default scope.
 */
export function resolveRunScope(input: { scope?: string; command?: string | null }): {
  scope: RunScope
  disabled?: string
} {
  if (parseRunScope(input.scope) !== "minimal") return { scope: "default" }
  const command = input.command?.trim()
  if (command && command !== "autopilot") {
    return {
      scope: "default",
      disabled: `--scope minimal is disabled for /${command}: full-feature runs (T2+) need repository exploration`,
    }
  }
  return { scope: "minimal" }
}

/**
 * Tools that list or search the repository. In minimal context they are denied
 * at the permission layer, not only discouraged in the prompt.
 */
export const MINIMAL_SCOPE_DENIED_TOOLS = [
  "glob",
  "grep",
  "codebase_search",
  "repo_overview",
  "task",
  "webfetch",
  "websearch",
] as const

/** Permission rules appended to a session created in the given scope. */
export function scopePermissionRules(scope: RunScope): Permission.Ruleset {
  if (scope !== "minimal") return []
  return MINIMAL_SCOPE_DENIED_TOOLS.map((permission) => ({
    permission,
    action: "deny" as const,
    pattern: "*",
  }))
}

/** Instruction block appended to minimal-context prompt/autopilot turns. */
export function scopeInstruction(scope: RunScope, targets: string[] = []): string | undefined {
  if (scope !== "minimal") return undefined
  const files = targets.map((target) => target.trim()).filter(Boolean)
  const targetLine = files.length > 0 ? ` (attached target file(s): ${files.join(", ")})` : ""
  return [
    "## Minimal context (T1 point edit)",
    `Work only with the target file named in the prompt${targetLine}.`,
    "Verify that the target file exists, read only that file, make the focused edit in it, run only the targeted check, and commit the single edit.",
    "Do not explore the repository: no glob/grep/codebase search, no repo_overview, no subagents, no `ls -R`, no directory reads or open tree, no reading all of `src/**`.",
    "If the target file is missing or the change genuinely needs multi-file exploration, stop and report that instead of scanning.",
  ].join("\n")
}

/** Command flag that carries minimal context to `/autopilot`. */
export function scopeCommandFlag(command: string | undefined, scope: RunScope | undefined): string {
  if (command !== "autopilot") return ""
  return scope === "minimal" ? "--scope minimal" : ""
}

/** Append a non-empty command flag to existing arguments. */
export function appendScopeFlag(args: string, flag: string): string {
  if (!flag) return args
  return `${args}${args.trim() ? " " : ""}${flag}`.trim()
}

/** `/autopilot` command arguments for an interrupted-run resume. */
export function resumeAutopilotArgs(scope: RunScope | undefined): string {
  return scope === "minimal" ? "resume --scope minimal" : "resume"
}

/** Append the minimal-context instruction to a rendered command template. */
export function applyScopeInstruction(template: string, minimal: boolean): string {
  if (!minimal) return template
  const instruction = scopeInstruction("minimal")
  return instruction ? `${template}\n\n${instruction}` : template
}

/**
 * Strip `--scope minimal` / `--scope=minimal` from an autopilot command's
 * argument list. Returns the remaining words and whether minimal was asked.
 * Unknown `--scope` values are left in place rather than silently swallowed.
 */
export function extractScopeFlag(argv: string[]): { minimal: boolean; words: string[] } {
  let minimal = false
  const words: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === "--scope") {
      const value = argv[i + 1]
      if (value === "minimal") {
        minimal = true
        i++
        continue
      }
      if (value === "default") {
        i++
        continue
      }
      words.push(token)
      continue
    }
    if (token === "--scope=minimal") {
      minimal = true
      continue
    }
    if (token === "--scope=default") continue
    words.push(token)
  }
  return { minimal, words }
}
