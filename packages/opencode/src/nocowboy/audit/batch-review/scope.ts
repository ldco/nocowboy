/**
 * The bounded review scope of one batch: combined diff + items + contracts.
 *
 * The reviewer must see exactly what can conflict and nothing else. Scope is
 * the union of the items' own diffs, their AC/verify directives, their item
 * review findings and the contracts more than one item changed — never the
 * whole repository. The scope is rendered deterministically and hashed, so the
 * cache can prove it is replaying an answer to the same question.
 *
 * Budget is explicit, not implicit: an oversized item diff is truncated with a
 * recorded marker, and whole item diffs are dropped (last item first) when the
 * total exceeds `maxBytes`. A dropped diff is named in the verdict, so a
 * shallow review can never masquerade as a complete one.
 */

import { createHash } from "node:crypto"
import type { ContractEntry, ContractKind, ContractOverlap } from "./contracts"

/** A reviewer finding as the item's own review reported it (no re-detection). */
export interface BatchItemFinding {
  path: string
  line: number
  message: string
  severity?: string
}

/** Everything the batch reviewer is allowed to know about one item. */
export interface BatchReviewItem {
  id: string
  title?: string
  /** Repository-relative changed paths. */
  changed: readonly string[]
  declared?: readonly string[]
  dependsOn?: readonly string[]
  acceptanceCriteria?: readonly string[]
  verify?: readonly string[]
  /** Findings the item's own reviewer already recorded. */
  findings?: readonly BatchItemFinding[]
  /** Per-item unified diff text. */
  diff?: string
  contracts?: readonly ContractEntry[]
}

export interface BatchReviewBudget {
  /** Maximum bytes of the rendered review scope. */
  maxBytes: number
  /** Maximum bytes of any single item's diff inside the scope. */
  maxItemDiffBytes: number
  /** Cumulative USD ceiling across the reviewer and its specialists. */
  maxCostUsd: number
  /** Maximum specialist runs after the reviewer (0-2). */
  maxSpecialists: number
}

export const DEFAULT_BATCH_REVIEW_BUDGET: BatchReviewBudget = {
  maxBytes: 120_000,
  maxItemDiffBytes: 40_000,
  maxCostUsd: 3,
  maxSpecialists: 2,
}

export const BATCH_REVIEW_DOMAINS = ["security", "api-db", "i18n"] as const
export type BatchReviewDomain = (typeof BATCH_REVIEW_DOMAINS)[number]

export interface BatchReviewScope {
  /** Rendered prompt body (bounded by the budget). */
  text: string
  /** SHA-256 of the full combined diff plus the canonical contract list. */
  hash: string
  /** Bytes of the rendered text; never above `maxBytes`. */
  bytes: number
  /** True when any content was cut or dropped by the budget. */
  truncated: boolean
  /** What the budget cut, named: `item:<id>: diff truncated`, `item:<id>: diff dropped`. */
  dropped: string[]
  /** Specialists selected from the changed contract kinds, at most 2. */
  specialists: BatchReviewDomain[]
}

const KIND_DOMAIN: Record<ContractKind, BatchReviewDomain> = {
  type: "api-db",
  route: "api-db",
  schema: "api-db",
  i18n: "i18n",
  event: "i18n",
  permission: "security",
  config: "security",
}

/**
 * Pick the specialists the contracts justify. Priority is fixed (security,
 * api-db, i18n) so the same batch always routes to the same specialists; the
 * cap is the budget's `maxSpecialists` (at most two by contract).
 */
export function selectSpecialists(
  contracts: readonly ContractOverlap[],
  maxSpecialists: number = DEFAULT_BATCH_REVIEW_BUDGET.maxSpecialists,
): BatchReviewDomain[] {
  const needed = new Set<BatchReviewDomain>()
  for (const overlap of contracts) needed.add(KIND_DOMAIN[overlap.kind])
  const ordered: BatchReviewDomain[] = []
  for (const domain of BATCH_REVIEW_DOMAINS) if (needed.has(domain)) ordered.push(domain)
  const cap = Math.max(0, Math.min(2, Math.floor(maxSpecialists)))
  return ordered.slice(0, cap)
}

function header(batchId: string, item: BatchReviewItem): string[] {
  const lines = [`## item ${item.id}${item.title ? ` — ${item.title}` : ""}`]
  lines.push(`changed files: ${item.changed.length === 0 ? "(none)" : item.changed.join(", ")}`)
  if (item.dependsOn && item.dependsOn.length > 0) lines.push(`depends_on: ${item.dependsOn.join(", ")}`)
  for (const criterion of item.acceptanceCriteria ?? []) lines.push(`acceptance: ${criterion}`)
  for (const verify of item.verify ?? []) lines.push(`verify: ${verify}`)
  for (const finding of item.findings ?? []) {
    lines.push(`item-review finding: ${finding.path}:${finding.line}${finding.severity ? ` [${finding.severity}]` : ""} ${finding.message}`)
  }
  if (item.contracts && item.contracts.length > 0) {
    lines.push("contracts changed:")
    for (const entry of item.contracts) {
      lines.push(`  ${entry.kind}:${entry.key} at ${entry.path}:${entry.line}${entry.removed ? " (removed)" : ""}`)
    }
  }
  lines.push(`batch: ${batchId}`)
  return lines
}

function canonicalContracts(contracts: readonly ContractOverlap[]): string {
  return contracts
    .map((overlap) => `${overlap.kind}:${overlap.key} <- ${overlap.items.map((item) => `${item.id}@${item.path}:${item.line}`).join(",")}`)
    .join("\n")
}

function limitDiff(diff: string, maxBytes: number): { text: string; truncated: boolean } {
  if (diff.length <= maxBytes) return { text: diff, truncated: false }
  return { text: `${diff.slice(0, Math.max(0, maxBytes))}\n… [diff truncated at ${maxBytes} bytes]`, truncated: true }
}

/**
 * Render the review scope. `fullHashSource` includes the untruncated combined
 * diff, so a budgeted prompt still caches under the identity of the real
 * change: shrinking the prompt must never make two different batches share one
 * cached verdict.
 */
export function buildReviewScope(input: {
  batchId: string
  items: readonly BatchReviewItem[]
  contracts: readonly ContractOverlap[]
  budget?: Partial<BatchReviewBudget>
}): BatchReviewScope {
  const budget: BatchReviewBudget = { ...DEFAULT_BATCH_REVIEW_BUDGET, ...(input.budget ?? {}) }
  const dropped: string[] = []
  const fullDiffParts: string[] = []
  const sections: Array<{ id: string; lines: string[] }> = []

  for (const item of input.items) {
    const diff = item.diff ?? ""
    fullDiffParts.push(`### ${item.id}\n${diff}`)
    const limited = limitDiff(diff, budget.maxItemDiffBytes)
    if (limited.truncated) dropped.push(`item:${item.id}: diff truncated`)
    sections.push({ id: item.id, lines: [...header(input.batchId, item), "```diff", limited.text, "```"] })
  }

  const contractLines = canonicalContracts(input.contracts)
  const contractsSection = input.contracts.length === 0
    ? ["## contracts changed by more than one item", "", "(none)"]
    : [
        "## contracts changed by more than one item",
        "",
        ...input.contracts.map(
          (overlap) =>
            `- ${overlap.kind}:${overlap.key} — ${overlap.items
              .map((item) => `${item.id} (${item.path}:${item.line}${item.removed ? ", removed" : ""})`)
              .join(", ")}`,
        ),
      ]

  const hash = createHash("sha256")
    .update(`${fullDiffParts.join("\n")}\n\n${contractLines}`)
    .digest("hex")

  const render = (): string => [...sections.flatMap((section) => section.lines), "", ...contractsSection].join("\n")

  // Drop whole item diffs from the last item backwards until the text fits.
  // The metadata (AC, verify, findings) is the cheap part and is kept.
  let text = render()
  for (let index = sections.length - 1; index >= 0 && Buffer.byteLength(text, "utf8") > budget.maxBytes; index--) {
    const section = sections[index]
    if (!section) continue
    const item = input.items.find((candidate) => candidate.id === section.id)
    dropped.push(`item:${section.id}: diff dropped`)
    sections[index] = {
      id: section.id,
      lines: [...header(input.batchId, item ?? { id: section.id, changed: [] }), "(diff omitted: batch budget)"],
    }
    text = render()
  }
  if (Buffer.byteLength(text, "utf8") > budget.maxBytes) {
    // A metadata-only scope can still exceed a tiny budget. Cut it and say so
    // instead of silently sending a different question than the hash names.
    // The marker is part of the bytes: `bytes` must never exceed `maxBytes`.
    const suffix = `\n… [scope truncated at ${budget.maxBytes} bytes]`
    const room = Math.max(0, budget.maxBytes - Buffer.byteLength(suffix, "utf8"))
    const bytes = Buffer.from(text, "utf8")
    const cut = bytes.subarray(0, room).toString("utf8")
    text = room > 0 ? `${cut}${suffix}` : Buffer.from(suffix, "utf8").subarray(0, Math.max(0, budget.maxBytes)).toString("utf8")
    dropped.push("scope truncated")
  }

  return {
    text,
    hash,
    bytes: Buffer.byteLength(text, "utf8"),
    truncated: dropped.length > 0,
    dropped,
    specialists: selectSpecialists(input.contracts, budget.maxSpecialists),
  }
}

export const BATCH_REVIEWER_ROLE = "batch-reviewer"

const ROLE_INTRO: Record<"reviewer" | BatchReviewDomain, string> = {
  reviewer:
    "You are the batch reviewer. You see the combined diff of several independently reviewed roadmap items that will merge together. Your job is to find defects that only exist BECAUSE the items interact: a contract one item changes and another still uses, duplicated behaviour, an ordering hazard, an AC of one item contradicted by another item's implementation, a removed or renamed symbol a neighbour imports, or i18n/config/permission drift.",
  security:
    "You are the security specialist for this batch. Focus only on permission/auth boundaries, config and env surface, and whether one item opens a bypass another item closes. Ignore style and unrelated defects.",
  "api-db":
    "You are the API/database specialist for this batch. Focus only on shared types, API routes and DB schema/migrations: an old shape still queried, a duplicated route with different behaviour, a migration and a query that disagree.",
  i18n:
    "You are the i18n/event specialist for this batch. Focus only on translation keys and event names: a key one item drops while another references it, a duplicated event with a different payload, a locale key rename that misses a consumer.",
}

/**
 * Render the prompt for one reviewer role. The output contract is fixed: a
 * JSON object with a `findings` array, and every finding carries `file`, `line`,
 * a single-line `quote`, `reasoning` and `affectedItems`. A claim without those
 * is rejected by the validator, so the prompt makes the cost of a guess clear.
 */
export function renderBatchReviewPrompt(input: {
  role: "reviewer" | BatchReviewDomain
  batchId: string
  scope: BatchReviewScope
  itemIds: readonly string[]
}): string {
  return [
    ROLE_INTRO[input.role],
    "",
    "Rules:",
    "1. Read-only. Never propose a patch as the answer; report the defect and its evidence.",
    "2. Every finding must carry: `file` (repo-relative, from the diff), `line` (1-based), `quote` (the exact single line from the file), `reasoning` (why the two items conflict), `affectedItems` (ids from the list below), `severity` (info|warning|error|critical) and `confidence` (confirmed|hypothesis).",
    "3. `confirmed` means the quote plus the contract prove the defect. A suspicion is `hypothesis` and never blocks the merge.",
    "4. A finding about one item alone is out of scope — item-review already ran. Report only cross-item effects.",
    "5. If nothing conflicts, return an empty findings array. Do not invent a finding to look useful.",
    "",
    `batch: ${input.batchId}`,
    `items: ${input.itemIds.join(", ")}`,
    "",
    "Answer with JSON only:",
    '{ "findings": [ { "file": string, "line": number, "quote": string, "reasoning": string, "affectedItems": string[], "severity": "info|warning|error|critical", "confidence": "confirmed|hypothesis", "contract": "type|route|schema|i18n|permission|config|event|interaction", "repro": string } ] }',
    "",
    "## review scope",
    "",
    input.scope.text,
  ].join("\n")
}
