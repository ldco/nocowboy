/**
 * Audit context-engine contract.
 *
 * `semantic/slice.ts` proves structure: symbols, edges and deterministic
 * findings. Structure alone cannot expose a logic defect, because the defect
 * lives in the expressions the graph does not keep. This module supplies the
 * missing half — a bounded, redacted excerpt of the source itself — without
 * turning one prompt into a whole-repository dump.
 *
 * The engine is pure over an injected reader: it never walks the filesystem on
 * its own, so a production run and a test run select exactly the same bytes for
 * the same input. Every field is deterministic; the bundle carries a stable
 * hash so a cache can prove it is serving the same context.
 */

import type { GraphSnapshot } from "../../knowledge-graph/provider"

/** Why one snippet was selected. The order is also the selection priority. */
export const CONTEXT_REASONS = ["changed", "hop", "definition", "type", "test", "doc", "config"] as const
export type ContextReason = (typeof CONTEXT_REASONS)[number]

/** One redacted source window. */
export interface ContextSnippet {
  /** Repository-relative, posix. */
  path: string
  reason: ContextReason
  /** 1-based inclusive line range of this window in the original file. */
  startLine: number
  endLine: number
  /** Redacted source lines. Line numbers are implicit (`startLine` + index). */
  lines: string[]
  /** True when lines were cut by the line cap or the byte budget. */
  truncated: boolean
}

/** A resolved call chain: `symbol -> symbol -> symbol`, worst confidence along it. */
export interface ContextCallChain {
  nodes: string[]
  confidence: "exact" | "heuristic"
}

/** A symbol definition the zone declares or reaches; metadata, not source. */
export interface ContextDefinition {
  id: string
  name: string
  path: string
}

/** A diff hunk already filtered to the zone and redacted. */
export interface ContextDiff {
  path: string
  text: string
  truncated: boolean
}

/** Framework role of one zone file, derived from a detected StackPack. */
export interface ContextBoundary {
  path: string
  role: "server" | "client" | "shared" | "unknown"
}

/**
 * Boundary conventions for one detected stack.
 *
 * `known: false` means detection recognised the stack name but no boundary
 * rules exist for it. Consumers must render it as unknown instead of guessing a
 * server/client split.
 */
export interface StackPackBoundary {
  stack: string
  known: boolean
  serverOnly: readonly RegExp[]
  clientOnly: readonly RegExp[]
  routeFiles: readonly { pattern: RegExp; kind: "page" | "endpoint" | "loader" }[]
  dataFetching: readonly string[]
  envPrivate: readonly RegExp[]
  envPublic: readonly RegExp[]
  /** Content directive that turns a file into a client module (e.g. `"use client"`). */
  clientDirective?: RegExp
}

/** The per-subsystem budget. Applied in selection order, never silently. */
export interface ContextBudget {
  /** Maximum bytes of rendered context content (source, diffs, metadata headers). */
  maxBytes: number
  maxSnippets: number
  maxLinesPerSnippet: number
  maxCallChains: number
}

export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  maxBytes: 24000,
  maxSnippets: 24,
  maxLinesPerSnippet: 120,
  maxCallChains: 40,
}

/** Injected source access. Implementations must be total: missing → `undefined`. */
export interface ContextSourceReader {
  /** Repository-relative candidates, posix; may contain ignored paths. */
  list(): readonly string[]
  /** File content as text, or `undefined` when missing, binary or too large. */
  read(path: string): string | undefined
}

/** Diff input supplied by the caller (already scoped by the caller). */
export interface ContextDiffInput {
  path: string
  text: string
}

export interface BuildAuditContextOptions {
  subsystem: string
  language: string
  /** The audited subsystem's files. Nothing outside this set supplies source. */
  zone: readonly string[]
  /** Changed subset of the zone. Omitted means the whole zone is the change. */
  changed?: readonly string[]
  graph?: GraphSnapshot
  reader: ContextSourceReader
  diff?: readonly ContextDiffInput[]
  budget?: Partial<ContextBudget>
  /** Override the StackPack boundaries instead of detecting them from manifests. */
  boundaries?: readonly StackPackBoundary[]
}

/** The prompt-ready result. */
export interface ContextBundle {
  subsystem: string
  language: string
  /** Zone files, sorted. */
  zoneFiles: string[]
  snippets: ContextSnippet[]
  callChains: ContextCallChain[]
  definitions: ContextDefinition[]
  diffs: ContextDiff[]
  /** Selected paths the reader could not return (missing, binary or oversized). */
  unreadable: string[]
  /** Included paths per related category, sorted. */
  tests: string[]
  docs: string[]
  config: string[]
  /** Detected stacks with their known boundary rules. */
  boundaries: StackPackBoundary[]
  /** Server/client role of each zone file touched by the bundle, sorted by path. */
  fileBoundaries: ContextBoundary[]
  budget: {
    maxBytes: number
    usedBytes: number
    truncated: boolean
    /** Paths whose source was dropped whole because no room was left. */
    dropped: string[]
  }
  /** Stable SHA-256 of the content; no timestamps, no hash-of-itself. */
  hash: string
}
