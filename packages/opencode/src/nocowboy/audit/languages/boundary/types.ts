/**
 * Trust-boundary contract shared by the per-framework adapters.
 *
 * A boundary is a place where bytes from outside the process enter trusted
 * code: an HTTP route, an IPC channel, a tool-call argument object, or an MCP
 * tool call. The rule does not care how the framework spells validation; an
 * adapter detects the schema, the validation point and the connection between
 * them, then reports a `BoundarySite` that is either validated or not.
 *
 * An adapter that does not exist for a framework is never a silent pass: the
 * framework is emitted as `unsupported-framework` coverage. This is the same
 * honesty rule as the language capability matrix.
 */

export const BOUNDARY_KINDS = ["http", "ipc", "tool", "mcp"] as const
export type BoundaryKind = (typeof BOUNDARY_KINDS)[number]

/** Source file passed to an adapter; `path` is repository-relative. */
export interface BoundaryFile {
  path: string
  source: string
}

/** Schema declaration discovered by an adapter. */
export interface BoundarySchema {
  name: string
  /** 1-based line of the declaration. */
  line: number
  /** Framework dialect: `zod`, `valibot`, `effect-schema`, `pydantic`, ... */
  framework: string
  /** True when the schema accepts arbitrary input (`z.any`, `Schema.Unknown`). */
  permissive: boolean
  /** Field names whose value is itself a schema. */
  nested: string[]
  /** True for `.partial()` / `Schema.partial` / `v.partial`. */
  partial: boolean
}

/** A validation call: the point where external input is checked. */
export interface BoundaryValidation {
  /** Schema name or expression used by the validation call. */
  schema: string
  /** 1-based line of the validation call. */
  line: number
  /** Human-readable proof, e.g. `User.safeParse(req.body)`. */
  detail: string
}

/**
 * One boundary occurrence. `validated` is the adapter's finding: the input is
 * checked against a non-permissive schema before use.
 */
export interface BoundarySite {
  path: string
  /** 1-based line of the boundary declaration. */
  line: number
  language: string
  kind: BoundaryKind
  /** Framework id (`express`, `effect-httpapi`, `electron-ipc`, `mcp-sdk`, ...). */
  framework: string
  /** Stable human identifier: route, channel, tool id or handler name. */
  symbol: string
  /** What untrusted input the boundary receives. */
  input: string
  /** Code snippet that proves the boundary exists. */
  evidence: string
  validated: boolean
  /** Schema used at the validation point, when validated. */
  schema?: string
  /** The validation call, when validated. */
  validation?: BoundaryValidation
  /** Why an unvalidated site is not validated (permissive/missing schema). */
  reason?: string
}

/** Framework that declares boundaries but has no adapter. */
export interface UnsupportedBoundary {
  path: string
  line: number
  language: string
  kind: BoundaryKind
  framework: string
  /** Stable literal so the report can group coverage entries. */
  reason: "unsupported-framework"
  evidence: string
}

export interface BoundaryAnalysis {
  sites: BoundarySite[]
  schemas: BoundarySchema[]
  validations: BoundaryValidation[]
  unsupported: UnsupportedBoundary[]
}

export function mergeAnalysis(results: readonly BoundaryAnalysis[]): BoundaryAnalysis {
  return {
    sites: results.flatMap((result) => result.sites),
    schemas: results.flatMap((result) => result.schemas),
    validations: results.flatMap((result) => result.validations),
    unsupported: results.flatMap((result) => result.unsupported),
  }
}
