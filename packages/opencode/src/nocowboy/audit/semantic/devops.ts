/**
 * Semantic devops topology focus.
 *
 * The deterministic devops adapters prove one config file at a time. They
 * cannot prove that the assembled topology has a single point of failure, that
 * an admin interface is reachable from the public entrypoint after all
 * redirects and middlewares are considered, that a stateful service has no
 * restore path, or that a service-to-service link crosses a trust boundary in
 * plaintext. Those are the semantic pass's share of the domain.
 *
 * The prompt gives the agent places to look, not findings. A claim still needs
 * evidence, a `file:line` and a repro, and stays a hypothesis until the
 * adversarial verifier confirms it.
 */

interface SemanticDevopsClass {
  id: string
  description: string
}

const SEMANTIC_DEVOPS_CLASSES: readonly SemanticDevopsClass[] = [
  {
    id: "topology-spof",
    description:
      "a critical path (ingress, proxy upstream, database, queue) depends on one instance/backend with no failover, retry or replica",
  },
  {
    id: "topology-admin",
    description:
      "an admin, status, metrics or dashboard endpoint is reachable from the public entrypoint after redirects and auth middlewares",
  },
  {
    id: "topology-backup",
    description:
      "a stateful service (database, object store, queue) has no backup, snapshot or restore path across the configuration",
  },
  {
    id: "topology-transport",
    description:
      "service-to-service traffic crosses a trust boundary without TLS, including a plaintext upstream reached by a proxy or a plain connection string",
  },
]

/** The prompt section; the caller places it in the semantic prompt. */
export function renderSemanticDevopsSection(): string[] {
  const lines: string[] = ["## DevOps topology focus", ""]
  for (const entry of SEMANTIC_DEVOPS_CLASSES) lines.push(`- \`${entry.id}\`: ${entry.description}`)
  lines.push(
    "",
    "These are places to look across files, not findings. A single-file config defect is already a deterministic devops finding and is out of scope here.",
    "",
  )
  return lines
}
