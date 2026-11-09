/**
 * One write path for model settings.
 *
 * Settings and the agent dialog must not each choose a file: models are a
 * user setting and live in the global config. This module is the single API
 * both surfaces call. The scope is mandatory — there is no implicit default —
 * and a project write of a model key is refused unless the caller explicitly
 * marks it as a project override.
 *
 * The override is carried on the wire as the scope value
 * "project-override" rather than an extra boolean: the generated SDK forwards
 * the scope field verbatim, while an unknown sibling field would be dropped by
 * its parameter builder. The server normalizes the value back to project.
 *
 * Authority for docs/features/config-single-source-of-truth.md and for the
 * audit-model-policy ticket (docs/backlog/working/1.27.0/).
 */

import { NoCowboyModelAuthority } from "./model-authority"

export namespace NoCowboyModelWrite {
  export const SCOPES = ["global", "project"] as const
  export type Scope = (typeof SCOPES)[number]

  /** Wire scope: project is the only one that needs an explicit override marker. */
  export type WireScope = Scope | "project-override"

  export type Target =
    | { readonly scope: "global" }
    | { readonly scope: "project"; readonly override: true }

  export type Input = {
    readonly set?: Record<string, unknown>
    readonly unset?: readonly (readonly string[])[]
  }

  export type Payload = {
    readonly scope: WireScope
    readonly set?: Record<string, unknown>
    readonly unset?: string[][]
  }

  export type Result = { readonly error?: unknown; readonly data?: unknown }

  export type OverlayResult = {
    readonly data?: { readonly targets?: { readonly global?: string; readonly project?: string } }
  }

  export type Client = {
    readonly config: {
      readonly overlayUpdate: (payload: Payload) => Promise<Result>
      readonly overlay?: (query: { scope: Scope }) => Promise<OverlayResult>
    }
  }

  export class ScopeError extends Error {
    constructor(message: string) {
      super(message)
      this.name = "ModelScopeError"
    }
  }

  /** Wire payload for a model write. Project scope requires the explicit marker. */
  export function payload(target: Target, input: Input): Payload {
    const scope: WireScope = target.scope === "project" ? "project-override" : "global"
    return {
      scope,
      ...(input.set ? { set: { ...input.set } } : {}),
      ...(input.unset ? { unset: input.unset.map((path) => [...path]) } : {}),
    }
  }

  /**
   * Normalize a wire scope. The explicit project override marker maps back to
   * the project scope with override=true. A missing scope is an error: a model
   * write never defaults to a file.
   */
  export function normalize(scope: string | undefined | null): { scope: Scope; override: boolean } {
    if (scope === "global") return { scope: "global", override: false }
    if (scope === "project") return { scope: "project", override: false }
    if (scope === "project-override") return { scope: "project", override: true }
    throw new ScopeError("model writes require an explicit scope: global, project or project-override")
  }

  /**
   * Why a model patch may not be written, or undefined when it may. A project
   * write of a model key is allowed only with the explicit override marker;
   * the server and the TUI apply this same rule.
   */
  export function problem(input: { scope: WireScope; patch: unknown }): string | undefined {
    if (input.scope !== "project") return undefined
    const paths = NoCowboyModelAuthority.modelPathsIn(input.patch)
    if (paths.length === 0) return undefined
    return (
      "model keys are global by default; pass the explicit project override to write them to the project config: " +
      paths.map((path) => path.join(".")).join(", ")
    )
  }

  /** Throwing form of problem(), used by the TUI before it sends a write. */
  export function validate(input: { scope: WireScope; patch: unknown }): void {
    const message = problem(input)
    if (message) throw new ScopeError(message)
  }

  /** The global config file a model write lands in, resolved by the server. */
  export async function target(client: Client): Promise<string | undefined> {
    const response = await client.config.overlay?.({ scope: "global" })
    return response?.data?.targets?.global
  }

  /** The single API shared by the Settings and agent model dialogs. */
  export async function write(client: Client, target: Target, input: Input): Promise<Result> {
    const body = payload(target, input)
    validate({ scope: body.scope, patch: body.set })
    return client.config.overlayUpdate(body)
  }
}
