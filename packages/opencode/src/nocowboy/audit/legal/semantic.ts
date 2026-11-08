/**
 * Semantic share of the legal domain.
 *
 * Purpose, minimisation, lawful basis, cross-border necessity and processor
 * relationships cannot be decided from a pattern. They are PII data-flow
 * questions: the agent gets them as classes to look for, and the existing
 * adversarial verifier still forces `confidence: "hypothesis"` until evidence
 * confirms the claim. This module is the vocabulary, not a finding source.
 */

interface SemanticLegalClass {
  id: string
  description: string
}

export const SEMANTIC_LEGAL_CLASSES: readonly SemanticLegalClass[] = [
  {
    id: "pii-data-flow",
    description:
      "personal data flows into analytics, logs, error reports, queues or third-party SDKs without a stated purpose or consent",
  },
  {
    id: "purpose-limitation",
    description:
      "data collected for one purpose is reused for an unrelated purpose, or a field has no stated purpose (minimisation)",
  },
  {
    id: "consent-validity",
    description:
      "consent is inferred, bundled, unprovable, or cannot be withdrawn through an implemented path",
  },
  {
    id: "cross-border-transfer",
    description:
      "a third-party SDK, tracker, cloud service or backup path transfers personal data outside the Russian Federation",
  },
  {
    id: "processor-relationship",
    description:
      "a processor receives personal data without an instruction/DPA boundary, or receives more than the task requires",
  },
  {
    id: "retention-and-deletion",
    description:
      "data outlives its purpose, a delete path leaves copies in caches/backups/analytics, or retention is not enforced",
  },
  {
    id: "marketing-consent",
    description:
      "advertising or newsletter sending relies on the processing consent, or has no working opt-out",
  },
]

/** The prompt section; the caller places it in the semantic prompt. */
export function renderSemanticLegalSection(): string[] {
  const lines: string[] = [
    "## Legal (152-ФЗ) focus",
    "",
    "These are PII data-flow places to look, not legal conclusions. Style, formatting and deterministic legal findings remain out of scope, and a claim stays a hypothesis until evidence proves it.",
    "",
  ]
  for (const entry of SEMANTIC_LEGAL_CLASSES) lines.push(`- \`${entry.id}\`: ${entry.description}`)
  lines.push("")
  return lines
}
