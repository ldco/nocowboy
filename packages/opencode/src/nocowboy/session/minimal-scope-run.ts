/**
 * `nocowboy run` glue for `--scope minimal`: effective scope resolution and
 * the extra prompt field. Keeps `cli/cmd/run.ts` within the structure ratchet;
 * the scope semantics live in `minimal-scope.ts`.
 */
import { parseRunScope, resolveRunScope, scopeInstruction, type RunScope } from "@/nocowboy/session/minimal-scope"

/** Parse the `--scope` flag once; the value flows into `resolveRunCommand`. */
export function requestedRunScope(value: string | undefined): RunScope {
  return parseRunScope(value)
}

/** Effective scope for the resolved command; warns when a full-feature run refuses minimal. */
export function resolveCliScope(
  requested: RunScope,
  command: string | undefined,
  warn: (message: string) => void,
): { scope: RunScope; disabled?: string } {
  const resolved = resolveRunScope({ scope: requested, command })
  if (resolved.disabled) warn(resolved.disabled)
  return resolved
}

/** Extra `session.prompt` fields carrying the minimal-context instruction. */
export function promptScopeFields(scope: RunScope, file: string | string[] | undefined): { system?: string } {
  const files = Array.isArray(file) ? file : file ? [file] : []
  const instruction = scopeInstruction(scope, files)
  return instruction ? { system: instruction } : {}
}

/** Guard for the interactive mode: it never runs with minimal context. */
export function interactiveScopeError(args: { interactive?: boolean; scope?: string }): string | undefined {
  return args.interactive && args.scope === "minimal" ? "--scope minimal cannot be used with --interactive" : undefined
}
