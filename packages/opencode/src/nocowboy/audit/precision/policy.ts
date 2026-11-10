/**
 * Merge-gate precision policy.
 *
 * A deterministic rule may gate a merge only after it has demonstrated zero
 * false positives on the clean corpus. This module is the single source of
 * truth for that posture: `registry.ts` layers it onto `CORE_RULES`, and the
 * precision gate (`registration.ts`) proves the declared corpus cases exist,
 * are clean, and stay clean when the rule runs.
 *
 * A rule absent from this catalog is still reported and still ratcheted up by
 * severity, but it is not a declared blocking rule: it has not passed the
 * clean-corpus bar. That is deliberate — the default is "not proven", not
 * "trusted".
 *
 * Pure data: no imports, so the registry can read it without an import cycle.
 */

export interface BlockingRuleSpec {
  /** Canonical language id. `any` for language-independent contract rules. */
  language: string
  /** Registry rule id. */
  ruleId: string
  /**
   * Clean-corpus case ids that pin this rule's zero-FP behaviour. Every id must
   * name a `verdict: "clean"` case in `corpus.ts`.
   */
  cleanCorpus: readonly string[]
  /**
   * Allowed false findings on the corpus before the rule loses blocking status.
   * Zero is the only value a blocking rule may ship with.
   */
  fpBudget: number
}

export const BLOCKING_RULE_POLICY: readonly BlockingRuleSpec[] = [
  {
    language: "typescript",
    ruleId: "quality-ratchet/empty-catch-uncommented",
    cleanCorpus: ["cq-ts-reliability-clean"],
    fpBudget: 0,
  },
  {
    language: "typescript",
    ruleId: "code-quality/flaky-test",
    cleanCorpus: ["cq-ts-tests-clean"],
    fpBudget: 0,
  },
  {
    language: "typescript",
    ruleId: "boundary/unvalidated-input",
    cleanCorpus: ["ts-api-receiver", "ts-tool-generic-boundary"],
    fpBudget: 0,
  },
  {
    language: "python",
    ruleId: "boundary/unvalidated-input",
    cleanCorpus: [
      "py-fastapi-typed-containers",
      "py-fastapi-pep604",
      "py-fastapi-annotated",
      "py-fastapi-multiline",
    ],
    fpBudget: 0,
  },
  {
    language: "any",
    ruleId: "contract/tool-permission",
    cleanCorpus: ["ts-tool-generic-contract"],
    fpBudget: 0,
  },
  {
    language: "any",
    ruleId: "contract/command-registry",
    cleanCorpus: ["ts-js-specifier"],
    fpBudget: 0,
  },
  {
    language: "any",
    ruleId: "contract/python-route-without-schema",
    cleanCorpus: ["py-contract-clean"],
    fpBudget: 0,
  },
  {
    language: "any",
    ruleId: "contract/go-handler-not-registered",
    cleanCorpus: ["go-contract-clean"],
    fpBudget: 0,
  },
  {
    language: "python",
    ruleId: "language/python/py-dynamic-eval",
    cleanCorpus: ["py-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "python",
    ruleId: "language/python/py-pickle-load",
    cleanCorpus: ["py-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "python",
    ruleId: "language/python/py-subprocess-shell-true",
    cleanCorpus: ["py-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "python",
    ruleId: "language/python/py-unsafe-yaml-load",
    cleanCorpus: ["py-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "typescript",
    ruleId: "language/typescript/ts-dynamic-eval",
    cleanCorpus: ["ts-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "typescript",
    ruleId: "language/typescript/ts-unsafe-html-sink",
    cleanCorpus: ["ts-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "typescript",
    ruleId: "language/typescript/ts-hardcoded-secret",
    cleanCorpus: ["ts-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "go",
    ruleId: "language/go/go-ignored-error",
    cleanCorpus: ["go-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "go",
    ruleId: "language/go/go-panic",
    cleanCorpus: ["go-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "shell",
    ruleId: "language/shell/sh-rm-rf-unquoted-variable",
    cleanCorpus: ["sh-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "shell",
    ruleId: "language/shell/sh-curl-pipe-shell",
    cleanCorpus: ["sh-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "shell",
    ruleId: "language/shell/sh-chmod-777",
    cleanCorpus: ["sh-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "shell",
    ruleId: "language/shell/sh-eval-downloaded",
    cleanCorpus: ["sh-pack-clean"],
    fpBudget: 0,
  },
  {
    language: "shell",
    ruleId: "language/shell/sh-publish-without-errexit",
    cleanCorpus: ["sh-pack-clean"],
    fpBudget: 0,
  },
]

function key(language: string, ruleId: string): string {
  return `${language.trim().toLowerCase()}\u0000${ruleId.trim()}`
}

const INDEX: ReadonlyMap<string, BlockingRuleSpec> = new Map(
  BLOCKING_RULE_POLICY.map((entry) => [key(entry.language, entry.ruleId), entry]),
)

/** The policy entry for a rule, or `undefined` when the rule is not blocking. */
export function blockingPolicyFor(language: string, ruleId: string): BlockingRuleSpec | undefined {
  return INDEX.get(key(language, ruleId))
}

/** Stable `language/ruleId` label used by reports and error messages. */
export function ruleLabel(language: string, ruleId: string): string {
  return `${language}/${ruleId}`
}
