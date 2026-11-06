/**
 * RENAR/SENAR invariants as deterministic audit rules.
 *
 * RENAR is a requirements-engineering methodology with no tooling. Three of its
 * measurable rules close real gaps in this harness:
 *
 *   Rule 4 — every requirement/spec has at least one positive and at least one
 *            negative test case. A positive-only spec certifies the happy path
 *            and says nothing about failure behaviour.
 *   Rule 5 — a per-sprint mutation spot-check. A mutant that survives the
 *            targeted tests proves the test does not assert behaviour; a killed
 *            mutant is the clean outcome. A manual attestation is the fallback
 *            when no automatic mutation runner is available.
 *   Scope — a changed file outside the task's declared scope is scope creep.
 *
 * These are process invariants, not language syntax rules, so findings use the
 * language id `any` (registered in `registry.ts`) and keep the real artefact in
 * `path`. The module is pure: callers inject a runner; nothing here spawns a
 * process. `mutation-runner.ts` holds the production runner.
 */

import { createFinding, dedupeFindings, type AuditFinding } from "../finding"

/** Language id for language-independent process rules. */
export const RENAR_LANGUAGE = "any"

/** Semver of this rule revision, written into every finding. */
export const RENAR_RULE_VERSION = "1.0.0"

export const RENAR_RULE_IDS = {
  testCasePairing: "renar/test-case-pairing",
  mutationSurvived: "renar/mutation-survived",
  spotCheckMissing: "renar/spot-check-missing",
  scopeCreep: "renar/scope-creep",
} as const

export class RenarRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RenarRuleError"
  }
}

/** Repository-relative path: forward slashes, no leading `./`. */
export function normalizeRepoPath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of paths) {
    const path = normalizeRepoPath(raw)
    if (!path || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}

// ── Rule 4: positive/negative test-case pairing ───────────────────────────

export type VerificationCaseKind = "positive" | "negative"

export interface VerificationCase {
  kind: VerificationCaseKind
  /** Stable case id or human title, used in evidence. */
  title?: string
  /** Test that implements the case. */
  path?: string
  line?: number
}

/** A requirement/spec and the cases that verify it. */
export interface SpecVerification {
  /** Stable spec id, e.g. a roadmap feature id or `SR-12`. */
  id: string
  /** Repo-relative path of the spec/verify declaration. */
  path: string
  line?: number
  cases: readonly VerificationCase[]
}

function caseLabel(item: VerificationCase): string {
  return item.title?.trim() || item.path?.trim() || "unnamed"
}

/**
 * RENAR Rule 4: a spec with positive cases but no negative case is a critical
 * finding. A spec with no positive case is a warning (the pair is incomplete in
 * the other direction). A spec with at least one of each is clean.
 */
export function checkTestCasePairing(specs: readonly SpecVerification[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const spec of specs) {
    const id = spec.id.trim()
    const path = normalizeRepoPath(spec.path)
    if (!id) throw new RenarRuleError("spec requires a non-empty id")
    if (!path) throw new RenarRuleError(`spec ${id} requires a non-empty path`)

    const positive = spec.cases.filter((item) => item.kind === "positive")
    const negative = spec.cases.filter((item) => item.kind === "negative")
    const line = spec.line ?? positive[0]?.line ?? negative[0]?.line ?? 1

    if (negative.length === 0) {
      findings.push(
        createFinding({
          language: RENAR_LANGUAGE,
          ruleId: RENAR_RULE_IDS.testCasePairing,
          ruleVersion: RENAR_RULE_VERSION,
          severity: "critical",
          confidence: "confirmed",
          detector: "deterministic",
          path,
          line,
          symbol: `${id}:negative`,
          evidence: [
            `spec ${id} declares ${positive.length} positive case(s) and no negative case`,
            ...positive.slice(0, 5).map((item) => `positive: ${caseLabel(item)}`),
          ],
          repro: `add at least one negative case to spec ${id} (${path})`,
          message: `RENAR Rule 4: spec ${id} has positive cases but no negative case`,
        }),
      )
    }

    if (positive.length === 0) {
      findings.push(
        createFinding({
          language: RENAR_LANGUAGE,
          ruleId: RENAR_RULE_IDS.testCasePairing,
          ruleVersion: RENAR_RULE_VERSION,
          severity: "warning",
          confidence: "confirmed",
          detector: "deterministic",
          path,
          line,
          symbol: `${id}:positive`,
          evidence: [
            `spec ${id} declares ${negative.length} negative case(s) and no positive case`,
            ...negative.slice(0, 5).map((item) => `negative: ${caseLabel(item)}`),
          ],
          repro: `add at least one positive case to spec ${id} (${path})`,
          message: `RENAR Rule 4: spec ${id} has no positive case`,
        }),
      )
    }
  }
  return dedupeFindings(findings)
}

// ── Rule 5: mutation spot-check ───────────────────────────────────────────

/** A single mutation: replace one unique source fragment and re-run its tests. */
export interface Mutation {
  id: string
  /** Repo-relative path of the changed file the mutant lives in. */
  path: string
  line: number
  /** Source fragment that must occur exactly once. */
  find: string
  /** Replacement fragment. */
  replace: string
  /** Test file or test command target that should detect the mutation. */
  testPath: string
}

/**
 * `killed` — the targeted test failed, so it checks the mutated behaviour.
 * `survived` — the test passed against a broken program: it certifies nothing.
 * `no-tests` — nothing was run for this mutant.
 * `invalid` — the mutation could not be applied or the result is unreadable.
 */
export type MutationVerdict = "killed" | "survived" | "no-tests" | "invalid"

export interface MutationResult {
  mutationId: string
  verdict: MutationVerdict
  /** Test output or the reason the mutation could not be evaluated. */
  detail: string
}

/** Injectable runner: tests supply a deterministic fake, production a process. */
export interface MutationRunner {
  run(mutation: Mutation): MutationResult | Promise<MutationResult>
}

/** Manual Rule 5 spot-check attestation, used when no runner is available. */
export interface SpotCheckAttestation {
  /** Who performed the manual spot-check. */
  by: string
  /** ISO-8601 timestamp. */
  at: string
  /** Changed files the manual spot-check covered. */
  files: readonly string[]
  /** Number of passing test cases manually executed. Must be positive. */
  checked: number
}

export interface MutationSpotCheckInput {
  /** Repo-relative files changed by the task. */
  changedFiles: readonly string[]
  /** Mutants generated for changed files; others are ignored. */
  mutations: readonly Mutation[]
  /** Automatic runner. Omit to require a manual attestation. */
  runner?: MutationRunner
  /** Manual fallback. */
  attestation?: SpotCheckAttestation
}

function normalizeAttestation(attestation: SpotCheckAttestation): { files: Set<string>; checked: number } {
  if (!attestation.by.trim()) throw new RenarRuleError("spot-check attestation requires a non-empty author")
  if (!Number.isFinite(Date.parse(attestation.at))) {
    throw new RenarRuleError("spot-check attestation requires an ISO-8601 timestamp")
  }
  if (!Number.isInteger(attestation.checked) || attestation.checked <= 0) {
    throw new RenarRuleError("spot-check attestation requires a positive number of checked cases")
  }
  const files = new Set(uniquePaths(attestation.files))
  if (files.size === 0) throw new RenarRuleError("spot-check attestation requires at least one covered file")
  return { files, checked: attestation.checked }
}

function validateMutation(mutation: Mutation): string | null {
  if (!mutation.id.trim()) return "mutation requires a non-empty id"
  if (!normalizeRepoPath(mutation.path)) return `mutation ${mutation.id} requires a non-empty path`
  if (!mutation.find) return `mutation ${mutation.id} requires a non-empty find fragment`
  if (!mutation.testPath.trim()) return `mutation ${mutation.id} requires a test path`
  return null
}

function mutationFinding(mutation: Mutation, detail: string): AuditFinding {
  return createFinding({
    language: RENAR_LANGUAGE,
    ruleId: RENAR_RULE_IDS.mutationSurvived,
    ruleVersion: RENAR_RULE_VERSION,
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    path: normalizeRepoPath(mutation.path),
    line: mutation.line,
    symbol: `mutation:${mutation.id}`,
    evidence: [
      `mutant ${mutation.id} survived targeted test ${mutation.testPath}`,
      `mutation: ${JSON.stringify(mutation.find)} -> ${JSON.stringify(mutation.replace)}`,
      detail.trim() || "targeted test exited 0",
    ],
    repro: `run ${mutation.testPath} against ${mutation.path}:${mutation.line} with the mutation applied`,
    message: `RENAR Rule 5: mutant ${mutation.id} survived — the test does not check behaviour`,
  })
}

function missingSpotCheckFinding(
  path: string,
  reason: string,
  context: { mutationId?: string; detail?: string } = {},
): AuditFinding {
  const evidence = [`changed file ${path} has no effective mutation spot-check`, reason]
  if (context.detail?.trim()) evidence.push(context.detail.trim())
  return createFinding({
    language: RENAR_LANGUAGE,
    ruleId: RENAR_RULE_IDS.spotCheckMissing,
    ruleVersion: RENAR_RULE_VERSION,
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path,
    line: 1,
    symbol: context.mutationId ? `mutation:${context.mutationId}` : `file:${path}`,
    evidence,
    repro: `run the mutation spot-check on ${path}, or attach a manual spot-check attestation`,
    message: `RENAR Rule 5: no mutation spot-check covers ${path}`,
  })
}

/**
 * Apply RENAR Rule 5 to the changed files.
 *
 * - A surviving mutant is a critical finding; a killed mutant is clean.
 * - `no-tests` / `invalid` results and runner exceptions are spot-check gaps.
 * - Without a runner every changed file must be covered by a manual
 *   attestation; uncovered files are findings. The attestation is a fallback,
 *   never a way to erase a concrete surviving mutant.
 * - Mutations outside `changedFiles` are ignored: the rule only audits the
 *   task's diff.
 */
export async function checkMutationSpotCheck(input: MutationSpotCheckInput): Promise<AuditFinding[]> {
  const changed = uniquePaths(input.changedFiles)
  const attestation = input.attestation ? normalizeAttestation(input.attestation) : undefined
  const relevant = input.mutations.filter((mutation) => changed.includes(normalizeRepoPath(mutation.path)))
  const findings: AuditFinding[] = []
  const covered = new Set<string>()

  if (input.runner) {
    const runner = input.runner
    for (const mutation of relevant) {
      covered.add(normalizeRepoPath(mutation.path))
      const invalid = validateMutation(mutation)
      if (invalid) {
        findings.push(
          missingSpotCheckFinding(normalizeRepoPath(mutation.path), invalid, { mutationId: mutation.id }),
        )
        continue
      }
      let result: MutationResult
      try {
        result = await runner.run(mutation)
      } catch (error) {
        findings.push(
          missingSpotCheckFinding(
            normalizeRepoPath(mutation.path),
            `mutation runner failed for ${mutation.id}`,
            {
              mutationId: mutation.id,
              detail: error instanceof Error ? error.message : String(error),
            },
          ),
        )
        continue
      }
      if (result.mutationId !== mutation.id) {
        findings.push(
          missingSpotCheckFinding(
            normalizeRepoPath(mutation.path),
            `mutation runner returned a result for ${result.mutationId}, expected ${mutation.id}`,
            { mutationId: mutation.id },
          ),
        )
        continue
      }
      if (result.verdict === "killed") continue
      if (result.verdict === "survived") {
        findings.push(mutationFinding(mutation, result.detail))
        continue
      }
      findings.push(
        missingSpotCheckFinding(normalizeRepoPath(mutation.path), `mutation ${mutation.id}: ${result.verdict}`, {
          mutationId: mutation.id,
          detail: result.detail,
        }),
      )
    }
  }

  for (const file of changed) {
    if (covered.has(file)) continue
    if (attestation?.files.has(file)) {
      covered.add(file)
      continue
    }
    const reason = input.runner
      ? attestation
        ? `no mutant was generated and the manual attestation covers: ${[...attestation.files].join(", ")}`
        : "no mutant was generated for this changed file"
      : "no mutation runner was supplied and no manual attestation covers this file"
    findings.push(missingSpotCheckFinding(file, reason))
  }

  return dedupeFindings(findings)
}

// ── Scope creep ───────────────────────────────────────────────────────────

export interface TaskScope {
  /** Glob patterns the task is allowed to touch. */
  include: readonly string[]
  /** Optional glob patterns carved out of the includes. */
  exclude?: readonly string[]
}

export interface ScopeCreepInput {
  /** Files changed by the task (e.g. `git diff --name-only`). */
  changedFiles: readonly string[]
  scope: TaskScope
  /** Task/feature id, used in the message. */
  taskId?: string
}

function escapeRegExp(character: string): string {
  return /[\\^$+?.()|{}[\]]/.test(character) ? `\\${character}` : character
}

/** Compile a repository glob (`**`, `*`, `?`, trailing slash) to a RegExp. */
export function globToRegExp(pattern: string): RegExp {
  let glob = normalizeRepoPath(pattern)
  if (!glob) throw new RenarRuleError("scope pattern must be non-empty")
  if (glob.endsWith("/")) glob += "**"
  let source = "^"
  for (let i = 0; i < glob.length; i++) {
    const character = glob[i]!
    if (character === "*") {
      if (glob[i + 1] === "*") {
        while (glob[i + 1] === "*") i++
        if (glob[i + 1] === "/") {
          i++
          source += "(?:.*/)?"
        } else {
          source += ".*"
        }
      } else {
        source += "[^/]*"
      }
      continue
    }
    if (character === "?") {
      source += "[^/]"
      continue
    }
    source += escapeRegExp(character)
  }
  source += "$"
  return new RegExp(source)
}

function compilePatterns(patterns: readonly string[]): RegExp[] {
  return patterns.map((pattern) => globToRegExp(pattern))
}

/** True when `path` matches an include pattern and no exclude pattern. */
export function isInScope(path: string, scope: TaskScope): boolean {
  const normalized = normalizeRepoPath(path)
  const include = compilePatterns(scope.include)
  const exclude = compilePatterns(scope.exclude ?? [])
  return include.some((pattern) => pattern.test(normalized)) && !exclude.some((pattern) => pattern.test(normalized))
}

/**
 * SENAR scope boundaries: every changed file must fall inside the task scope.
 * A file outside it is scope creep — either unplanned work or an edit that
 * escaped review.
 */
export function checkScopeCreep(input: ScopeCreepInput): AuditFinding[] {
  const include = input.scope.include.filter((pattern) => normalizeRepoPath(pattern))
  if (include.length === 0) throw new RenarRuleError("task scope requires at least one include pattern")
  const scope: TaskScope = { include, exclude: input.scope.exclude ?? [] }
  const task = input.taskId?.trim()
  const findings: AuditFinding[] = []

  for (const path of uniquePaths(input.changedFiles)) {
    if (isInScope(path, scope)) continue
    findings.push(
      createFinding({
        language: RENAR_LANGUAGE,
        ruleId: RENAR_RULE_IDS.scopeCreep,
        ruleVersion: RENAR_RULE_VERSION,
        severity: "error",
        confidence: "confirmed",
        detector: "deterministic",
        path,
        line: 1,
        symbol: "scope-creep",
        evidence: [
          `changed file ${path} is outside the task scope${task ? ` of ${task}` : ""}`,
          `scope include: ${include.join(", ")}`,
          ...(scope.exclude && scope.exclude.length > 0 ? [`scope exclude: ${scope.exclude.join(", ")}`] : []),
        ],
        repro: "git diff --name-only",
        message: `SENAR scope boundary: ${path} is outside the declared task scope${task ? ` (${task})` : ""}`,
      }),
    )
  }
  return dedupeFindings(findings)
}
