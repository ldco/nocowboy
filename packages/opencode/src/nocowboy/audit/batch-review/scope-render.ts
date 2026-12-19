import type { ContractEntry, ContractOverlap } from "./contracts"

interface HeaderFinding {
  path: string
  line: number
  message: string
  severity?: string
}

interface HeaderItem {
  id: string
  title?: string
  changed: readonly string[]
  dependsOn?: readonly string[]
  acceptanceCriteria?: readonly string[]
  verify?: readonly string[]
  findings?: readonly HeaderFinding[]
  contracts?: readonly ContractEntry[]
}

function contractLines(contracts: readonly ContractEntry[]): string[] {
  return contracts.map(
    (entry) => `  ${entry.kind}:${entry.key} at ${entry.path}:${entry.line}${entry.removed ? " (removed)" : ""}`,
  )
}

function pushItemMetadata(lines: string[], item: HeaderItem): void {
  if (item.dependsOn && item.dependsOn.length > 0) lines.push(`depends_on: ${item.dependsOn.join(", ")}`)
  for (const criterion of item.acceptanceCriteria ?? []) lines.push(`acceptance: ${criterion}`)
  for (const verify of item.verify ?? []) lines.push(`verify: ${verify}`)
  for (const finding of item.findings ?? []) {
    lines.push(
      `item-review finding: ${finding.path}:${finding.line}${finding.severity ? ` [${finding.severity}]` : ""} ${finding.message}`,
    )
  }
}

export function itemHeader(batchId: string, item: HeaderItem): string[] {
  const lines = [`## item ${item.id}${item.title ? ` — ${item.title}` : ""}`]
  lines.push(`changed files: ${item.changed.length === 0 ? "(none)" : item.changed.join(", ")}`)
  pushItemMetadata(lines, item)
  if (item.contracts && item.contracts.length > 0) {
    lines.push("contracts changed:", ...contractLines(item.contracts))
  }
  lines.push(`batch: ${batchId}`)
  return lines
}

export function canonicalContracts(contracts: readonly ContractOverlap[]): string {
  return contracts
    .map((overlap) => `${overlap.kind}:${overlap.key} <- ${overlap.items.map((item) => `${item.id}@${item.path}:${item.line}`).join(",")}`)
    .join("\n")
}

export function limitDiff(diff: string, maxBytes: number): { text: string; truncated: boolean } {
  if (diff.length <= maxBytes) return { text: diff, truncated: false }
  return { text: `${diff.slice(0, Math.max(0, maxBytes))}\n… [diff truncated at ${maxBytes} bytes]`, truncated: true }
}
