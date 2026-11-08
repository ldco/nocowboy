/**
 * Clean corpus.
 *
 * A blocking rule is only trusted after it stays silent on code that is correct
 * by construction. The corpus is deliberately in-tree and small: representative
 * clean snippets for the stacks the harness meets (FastAPI/Python, Nest and
 * plain TypeScript, Go, Rust), plus one defect case per blocking rule so the
 * precision report can distinguish "rule never fires" from "rule fires where it
 * should".
 *
 * The corpus is not a copy of external projects. It is a curated set of
 * snippets that pin the false-positive classes found in 1.23.0:
 *
 *   - Python annotations: `list[int]`, `Dict[str, str]`, `Optional[list[str]]`,
 *     PEP 604 unions, `Annotated`, forward references;
 *   - a `.js` specifier imported from a TypeScript source (NodeNext style);
 *   - `Tool.define<Params, Meta, Scope, "id">(…)` with type arguments;
 *   - an inline `permission: "…"` tool binding;
 *   - the `api` route receiver and NestJS decorators (unsupported framework,
 *     never a false finding);
 *   - clean packages for every security rule that gates a merge.
 *
 * The snippets live in `corpus.json`, not in this module, for a concrete
 * reason: the audit scans its own source. A `export const …` or
 * `password: "…"` inside a TypeScript string literal is invisible to the
 * compiler but visible to the graph export regex and the pack line matchers,
 * so embedding the corpus in code would make the audit report its own fixtures.
 * JSON is outside every audited extension.
 *
 * `scan.ts` runs the real adapters; `report.ts` classifies each finding as
 * confirmed or false from this declaration. A clean case that starts producing
 * a finding turns the report red, so a regression cannot silently ship.
 */

import payload from "./corpus.json"

export type CorpusVerdict = "clean" | "defect"

/** Which adapter family scans a case. */
export type CorpusKind = "boundary" | "pack" | "contract" | "quality"

export interface CorpusFile {
  /** Repository-relative path; the extension selects the adapter. */
  path: string
  source: string
}

export interface CorpusCase {
  /** Stable id used by the precision policy and the registration gate. */
  id: string
  kind: CorpusKind
  /** Primary language of the case; `any` for multi-language contract trees. */
  language: string
  verdict: CorpusVerdict
  files: readonly CorpusFile[]
  /**
   * Rules that must fire on a `defect` case. A finding whose rule is not listed
   * is an over-reach and counts as a false positive. Required for `defect`.
   */
  expectedRules?: readonly string[]
  /** The false-positive class or defect this case pins. */
  note: string
}

const KINDS: ReadonlySet<string> = new Set(["boundary", "pack", "contract", "quality"])
const VERDICTS: ReadonlySet<string> = new Set(["clean", "defect"])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function nonEmptyString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} requires a non-empty string`)
  return value
}

function parseFile(value: unknown, where: string): CorpusFile {
  if (!isRecord(value)) throw new Error(`${where} must be an object`)
  return { path: nonEmptyString(value.path, `${where}.path`), source: nonEmptyString(value.source, `${where}.source`) }
}

/** Validate the JSON at load time so a malformed corpus fails loudly, not silently. */
export function parseCorpus(value: unknown): CorpusCase[] {
  if (!isRecord(value) || !Array.isArray(value.cases)) {
    throw new Error('corpus requires a "cases" array')
  }
  const seen = new Set<string>()
  return value.cases.map((raw, index) => {
    const where = `corpus case ${index}`
    if (!isRecord(raw)) throw new Error(`${where} must be an object`)
    const id = nonEmptyString(raw.id, `${where}.id`)
    if (seen.has(id)) throw new Error(`duplicate corpus case id "${id}"`)
    seen.add(id)
    const kind = nonEmptyString(raw.kind, `${where}.kind`)
    if (!KINDS.has(kind)) throw new Error(`${where}.kind is invalid: ${kind}`)
    const verdict = nonEmptyString(raw.verdict, `${where}.verdict`)
    if (!VERDICTS.has(verdict)) throw new Error(`${where}.verdict is invalid: ${verdict}`)
    if (!Array.isArray(raw.files) || raw.files.length === 0) throw new Error(`${where}.files must not be empty`)
    const expectedRules = raw.expectedRules
    if (verdict === "defect" && (!Array.isArray(expectedRules) || expectedRules.length === 0)) {
      throw new Error(`${where} is a defect case and requires expectedRules`)
    }
    if (expectedRules !== undefined && (!Array.isArray(expectedRules) || expectedRules.some((rule) => typeof rule !== "string"))) {
      throw new Error(`${where}.expectedRules must be a string array`)
    }
    return {
      id,
      kind: kind as CorpusKind,
      language: nonEmptyString(raw.language, `${where}.language`),
      verdict: verdict as CorpusVerdict,
      files: raw.files.map((file, fileIndex) => parseFile(file, `${where}.files[${fileIndex}]`)),
      ...(expectedRules !== undefined ? { expectedRules: [...(expectedRules as string[])] } : {}),
      note: nonEmptyString(raw.note, `${where}.note`),
    }
  })
}

export const CLEAN_CORPUS: readonly CorpusCase[] = parseCorpus(payload)
