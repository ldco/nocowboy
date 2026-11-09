/**
 * Render the audit model policy into the report.
 *
 * A model identity that is not in the artifact cannot be audited later, so the
 * report names, per domain: provider, model, catalog version, vendor, image
 * capability, prompt hash, calls, tokens, cost and elapsed time. Unavailable
 * roles and every refused domain are listed with their reason.
 */

import type { AuditDomainUsage, AuditModelIdentity, AuditPolicySummary } from "./report-types"

function cell(value: string | number | undefined): string {
  if (value === undefined || value === "") return "—"
  return String(value).replace(/\|/g, "\\|")
}

function short(value: string | undefined, length = 12): string {
  if (!value) return "—"
  return `\`${value.slice(0, length)}\``
}

function roleOf(models: readonly AuditModelIdentity[], domain: string): AuditModelIdentity | undefined {
  return models.find((model) => model.domain === domain)
}

function usageOf(usage: readonly AuditDomainUsage[], domain: string): AuditDomainUsage | undefined {
  return usage.find((row) => row.domain === domain)
}

/** Domains worth a report row: they ran, are unavailable, or were configured. */
function domains(summary: AuditPolicySummary): string[] {
  const names = new Set<string>()
  for (const row of summary.usage) names.add(row.domain)
  for (const row of summary.unchecked) names.add(row.domain)
  for (const row of summary.models) if (row.domain !== "default") names.add(row.domain)
  return [...names].sort()
}

/** Markdown block for the "Agent audit" section. */
export function renderPolicySection(summary: AuditPolicySummary): string[] {
  const lines = ["### Model policy", ""]
  lines.push(`- ${formatPolicySummary(summary)}`)
  lines.push(`- Data regime: **${summary.regime}** — ${summary.egress}`)
  if (summary.budget) lines.push(`- Budget: ${summary.budget}`)
  if (summary.limits) {
    const limits = summary.limits
    const parts = [
      limits.maxTokens !== undefined ? `${limits.maxTokens} token(s)` : undefined,
      limits.timeoutMs !== undefined ? `${limits.timeoutMs}ms timeout` : undefined,
      limits.retries !== undefined ? `${limits.retries} retr${limits.retries === 1 ? "y" : "ies"}` : undefined,
    ].filter((item): item is string => item !== undefined)
    if (parts.length > 0) lines.push(`- Call limits: ${parts.join(", ")}; temperature is not set by the audit pass`)
  }
  if (summary.verifier) {
    const verifier = summary.verifier
    lines.push(
      `- Verifier: \`${verifier.provider}/${verifier.model}\` (vendor \`${verifier.vendor}\`, version \`${verifier.version}\`, image: ${verifier.image ? "yes" : "no"}) — ${verifier.status === "ok" ? "independent" : `unavailable: ${verifier.reason ?? "unknown reason"}`}`,
    )
  } else {
    lines.push("- Verifier: not configured; findings stay unverified")
  }
  if (summary.problems.length > 0) {
    lines.push("")
    lines.push("Policy problems:")
    for (const problem of summary.problems) lines.push(`- ${problem}`)
  }

  const names = domains(summary)
  if (names.length > 0) {
    lines.push("")
    lines.push(
      "| domain | model | provider | version | vendor | image | calls | tokens | cost | time | prompt hash | slice hash | requirement hash | prompt redactions | status |",
    )
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for (const domain of names) {
      const model = roleOf(summary.models, domain)
      const usage = usageOf(summary.usage, domain)
      const status = usage?.status ?? model?.status ?? "unchecked"
      const reason = usage?.reason ?? model?.reason
      lines.push(
        [
          `\`${domain}\``,
          cell(model ? `${model.provider}/${model.model}` : usage?.provider && usage.model ? `${usage.provider}/${usage.model}` : undefined),
          cell(model?.provider ?? usage?.provider),
          cell(model?.version ?? usage?.version),
          cell(model?.vendor),
          cell(model ? (model.image ? "yes" : "no") : usage?.image === true ? "yes" : usage?.image === false ? "no" : undefined),
          cell(usage?.calls),
          cell(usage?.tokens),
          usage?.costUsd !== undefined ? `$${usage.costUsd.toFixed(4)}` : "—",
          usage?.elapsedMs !== undefined ? `${Math.round(usage.elapsedMs)}ms` : "—",
          short(usage?.promptHash),
          short(usage?.sliceHash),
          short(usage?.requirementHash),
          cell(usage?.redactions),
          status === "ok" ? "ok" : `unchecked: ${cell(reason)}`,
        ].join(" | ").replace(/^/, "| ").replace(/$/, " |"),
      )
    }
  }

  const fallbacks = summary.models.filter((model) => model.fallbackFrom)
  if (fallbacks.length > 0) {
    lines.push("")
    lines.push("Fallbacks in force:")
    for (const model of fallbacks) {
      lines.push(
        `- \`${model.domain}\`: ${model.fallbackFrom} → \`${model.provider}/${model.model}\``,
      )
    }
  }

  lines.push("")
  return lines
}

/**
 * One-line summary for the headed block: what ran and how much stayed
 * unchecked. The egress rule has its own bullet so it is not repeated here.
 */
export function formatPolicySummary(summary: AuditPolicySummary): string {
  const used = summary.usage.length
  const models = new Set(
    summary.usage.map((row) => (row.provider && row.model ? `${row.provider}/${row.model}` : undefined)).filter(Boolean),
  )
  const unchecked = summary.unchecked.length
  return `model policy: ${models.size > 0 ? [...models].join(", ") : "no model ran"}; ${used} domain(s) ran, ${unchecked} unchecked`
}
