import { Wildcard } from "@/util/wildcard"
import type { Rule, Ruleset } from "./rule"

/**
 * Hard prohibition on file mutations outside the working directories.
 *
 * Mutating tools (write, edit, apply_patch, search_replace, …) call
 * `assertExternalDirectoryEffect` with `access: "write"`. The permission
 * service rejects those requests in every mode — including YOLO — unless the
 * user wrote an explicit allow rule for a concrete external path.
 *
 * The global allow-everything grant is `{"*": {"*": "allow"}}`; its pattern is
 * the bare wildcard and is therefore NOT an explicit path allow. That is what
 * keeps YOLO from lifting the prohibition (same class of invariant as
 * `external_directory` safety and config protection).
 */
export namespace WriteOutside {
  /** Metadata marker placed on file-mutation external-directory asks. */
  export const ACCESS = "write" as const

  /**
   * Permissions whose concrete allow rule grants a mutation outside the
   * working directories. `external_directory` is the tool boundary; `edit` is
   * accepted because a user may write the path allow under the edit key.
   */
  const MUTATION_PERMISSIONS = new Set(["external_directory", "edit"])

  /** True when the request is an external-directory ask for a file mutation. */
  export function isRequest(request: { permission: string; metadata?: Record<string, any> }): boolean {
    return request.permission === "external_directory" && request.metadata?.access === ACCESS
  }

  /** A concrete allow: an allow rule for a mutation permission naming a real path. */
  function grants(rule: Rule): boolean {
    if (rule.action !== "allow") return false
    if (rule.pattern === "*") return false
    return rule.permission === "*" || MUTATION_PERMISSIONS.has(rule.permission)
  }

  /**
   * Whether rulesets contain an explicit allow covering every requested
   * pattern. The concrete filepath is tested too so a per-file rule
   * (`/outside/file.ts`) works when the request pattern is `/outside/*`.
   */
  export function allowed(
    input: { filepath?: unknown; patterns: readonly string[] },
    ...sets: Array<Ruleset | undefined>
  ): boolean {
    const filepath = typeof input.filepath === "string" ? input.filepath : undefined
    const rules = sets.flatMap((set) => set ?? [])
    return input.patterns.every((pattern) =>
      rules.some(
        (rule) =>
          grants(rule) &&
          (Wildcard.match(pattern, rule.pattern) || (filepath !== undefined && Wildcard.match(filepath, rule.pattern))),
      ),
    )
  }
}
