/**
 * Semantic code-quality focus.
 *
 * The deterministic code-quality rules prove size, duplication, error-path
 * shape and test determinism. They cannot prove an architectural boundary is
 * violated, that a failure is routed to the wrong branch, or that a test
 * asserts an implementation detail. Those are the semantic pass's share of the
 * domain, and this module is the single vocabulary for it.
 *
 * The prompt gives the agent places to look, not findings. A claim still needs
 * evidence, a file:line and a repro, and stays a hypothesis until the
 * adversarial verifier confirms it (`validator.ts`).
 */

interface SemanticCodeQualityClass {
  id: string
  description: string
}

export const SEMANTIC_CODE_QUALITY_CLASSES: readonly SemanticCodeQualityClass[] = [
  {
    id: "architecture",
    description:
      "a module boundary, dependency direction or layer contract is violated, including cohesion/coupling that a symbol graph makes visible",
  },
  {
    id: "error-path",
    description:
      "a failure is swallowed, retried without a bound/timeout, or routed to a branch that hides the original error",
  },
  {
    id: "concurrency-resource",
    description:
      "shared state races, a subscription/timer/handle escapes its lifetime, or shutdown does not release a resource",
  },
  {
    id: "test-quality",
    description:
      "a test asserts an implementation detail, omits the negative path, or can only pass against broken behavior",
  },
  {
    id: "api-contract",
    description:
      "a public API makes an invalid state representable, breaks an invariant at its boundary, or is not backward compatible",
  },
]

/** The prompt section; the caller places it in the semantic prompt. */
export function renderSemanticCodeQualitySection(): string[] {
  const lines: string[] = ["## Code-quality focus", ""]
  for (const entry of SEMANTIC_CODE_QUALITY_CLASSES) lines.push(`- \`${entry.id}\`: ${entry.description}`)
  lines.push(
    "",
    "These are places to look, not findings. Style, naming, formatting, documentation and deterministic rule results remain out of scope.",
    "",
  )
  return lines
}
