/**
 * Semantic security focus.
 *
 * The deterministic security rules prove the constructs they can see: a weak
 * algorithm literal, a dynamic SQL string, a wildcard IAM action. They cannot
 * prove that an authorization decision is wrong, that a lookup trusts a client
 * id, that a business workflow can be replayed, or that a data flow crosses a
 * trust boundary. Those are the semantic pass's share of the domain, and this
 * module is the single vocabulary for it.
 *
 * The prompt gives the agent places to look, not findings. A claim still needs
 * evidence, a file:line and a repro, and stays a hypothesis until the
 * adversarial verifier confirms it (`validator.ts`).
 */

interface SemanticSecurityClass {
  id: string
  description: string
}

const SEMANTIC_SECURITY_CLASSES: readonly SemanticSecurityClass[] = [
  {
    id: "authorization",
    description:
      "an authorization decision is made on the wrong subject, role or scope, or a function-level check is skipped on one path",
  },
  {
    id: "idor",
    description:
      "an object is fetched or mutated by a client-supplied identifier without an ownership, tenant or membership constraint",
  },
  {
    id: "business-logic",
    description:
      "a workflow can be replayed, skipped, reordered or driven by client-supplied money/quantity values, including check-then-act races",
  },
  {
    id: "ssrf",
    description:
      "a request target is influenced by the client and reaches an internal network, metadata endpoint or redirect chain",
  },
  {
    id: "deserialization",
    description:
      "untrusted bytes reach a parser, template or deserializer that can execute or instantiate attacker-controlled data",
  },
  {
    id: "data-flow",
    description:
      "personal or secret data crosses a trust boundary into a log, response, export, cache or third party without the required control",
  },
  {
    id: "threat-model",
    description:
      "a trust boundary, authentication flow or attack surface in the zone has no stated control, or the stated control does not cover the flow",
  },
]

/** The prompt section; the caller places it in the semantic prompt. */
export function renderSemanticSecuritySection(): string[] {
  const lines: string[] = ["## Security focus", ""]
  for (const entry of SEMANTIC_SECURITY_CLASSES) lines.push(`- \`${entry.id}\`: ${entry.description}`)
  lines.push(
    "",
    "These are places to look, not findings. Deterministic rule results are already reported and remain out of scope; manual attestation (pentest, cloud IAM review, threat-model sign-off) is never a semantic pass.",
    "",
  )
  return lines
}
