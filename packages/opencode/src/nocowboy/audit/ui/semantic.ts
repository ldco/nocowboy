/**
 * Semantic share of the UI/UX domain: copywriting, visual hierarchy and UX
 * flows that no pattern can prove.
 *
 * The model is INJECTED at this seam. Production supplies an agent that reads
 * the rendered screen and the component tree; tests supply a deterministic
 * fake. The output goes through the same adversarial validator as the rest of
 * the semantic pass: a claim without `file:line`, evidence or a repro is
 * discarded, and every accepted claim stays `confidence: "hypothesis"` until
 * the verifier confirms it.
 *
 * Unchecked is never silent: an empty zone, a failed agent call or an invalid
 * payload is reported as `unchecked` with its reason.
 *
 * Pure: no model, no network, no filesystem.
 */

import { createFinding, type AuditFinding } from "../finding"
import { validateSemanticClaim, type SemanticRejection } from "../semantic/validator"
import { UI_RULE_IDS, UI_RULES, UI_SEMANTIC_CLASSES, semanticClassOf, uiRule } from "./catalog"
import type { UiFile } from "./text"

export interface UiSemanticAgentRequest {
  /** Stable zone name, e.g. `ui:src/components`. */
  subsystem: string
  /** The classes the agent may report, with their descriptions. */
  classes: readonly { id: string; description: string }[]
  /** Bounded source context: the UI files in the zone. */
  files: readonly UiFile[]
}

/** The seam a production model plugs into. Tests use a deterministic fake. */
export interface UiSemanticAgent {
  analyze(request: UiSemanticAgentRequest): Promise<unknown>
  usage?(): { costUsd: number; calls: number; model?: string; tokens?: number }
}

export interface UiSemanticResult {
  status: "clean" | "findings" | "unchecked"
  /** True only when the agent completed and returned a valid payload. */
  checked: boolean
  /** Why the zone is unchecked; empty for a checked run. */
  reason: string
  findings: AuditFinding[]
  rejected: SemanticRejection[]
  /** The vocabulary the agent was asked to use. */
  classes: readonly { id: string; description: string }[]
}


function readClass(claim: unknown): string | undefined {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) return undefined
  const value = (claim as Record<string, unknown>).class
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function payloadList(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const findings = (value as { findings?: unknown }).findings
    if (Array.isArray(findings)) return findings
  }
  return undefined
}

/**
 * Run the semantic UI pass over one zone. Never throws: a failed call becomes
 * an `unchecked` result so the report cannot read it as clean.
 */
export async function analyzeUiSemantics(
  files: readonly UiFile[],
  agent: UiSemanticAgent,
  subsystem = "ui",
): Promise<UiSemanticResult> {
  const classes = UI_SEMANTIC_CLASSES.map((entry) => ({ id: entry.id, description: entry.description }))
  if (files.length === 0) {
    return {
      status: "unchecked",
      checked: false,
      reason: "no UI files in the zone; the semantic pass had nothing to read",
      findings: [],
      rejected: [],
      classes,
    }
  }
  let payload: unknown
  try {
    payload = await agent.analyze({ subsystem, classes, files })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      status: "unchecked",
      checked: false,
      reason: `semantic agent failed: ${reason}`,
      findings: [],
      rejected: [],
      classes,
    }
  }
  const list = payloadList(payload)
  if (!list) {
    return {
      status: "unchecked",
      checked: false,
      reason: "semantic agent returned no findings array",
      findings: [],
      rejected: [],
      classes,
    }
  }
  const { findings, rejected } = collectSemanticFindings(list, files)
  return {
    status: findings.length > 0 ? "findings" : "clean",
    checked: true,
    reason: "",
    findings,
    rejected,
    classes,
  }
}

function collectSemanticFindings(
  list: readonly unknown[],
  files: readonly UiFile[],
): { findings: AuditFinding[]; rejected: SemanticRejection[] } {
  const paths = files.map((file) => file.path)
  const findings: AuditFinding[] = []
  const rejected: SemanticRejection[] = []
  for (const item of list) {
    const validation = validateSemanticClaim(item, { files: paths })
    const classId = readClass(item)
    const semanticClass = classId ? semanticClassOf(classId) : undefined
    if (classId !== undefined && !semanticClass) {
      rejected.push({ claim: item, problems: [`class "${classId}" is not a UI/UX semantic class`] })
      continue
    }
    if (!validation.ok) {
      rejected.push({ claim: item, problems: validation.problems })
      continue
    }
    const rule = uiRule(semanticClass?.ruleId ?? UI_RULE_IDS.copyUnclear)
    const claim = validation.claim
    findings.push(
      createFinding({
        language: "ui",
        ruleId: rule.id,
        ruleVersion: rule.version,
        severity: claim.severity ?? "warning",
        confidence: "hypothesis",
        detector: "semantic",
        path: claim.file,
        line: claim.line,
        evidence: [`${claim.file}:${claim.line} ${claim.claim}`, ...claim.evidence],
        repro: claim.repro,
        message: `[${rule.title}] ${claim.claim}`,
        ...(claim.symbol ? { symbol: claim.symbol } : {}),
      }),
    )
  }
  return { findings, rejected }
}

/** The prompt section; the caller places it in the semantic prompt. */
export function renderUiSemanticSection(): string[] {
  const lines: string[] = [
    "## UI/UX focus",
    "",
    "These are UX places to look, not findings. A claim needs the rendered state or the component source as evidence, and stays a hypothesis until the verifier confirms it.",
    "",
  ]
  for (const entry of UI_SEMANTIC_CLASSES) lines.push(`- \`${entry.id}\`: ${entry.description}`)
  lines.push("")
  return lines
}

/** Rule ids whose detector is semantic; the report never counts them as deterministic. */
export const UI_SEMANTIC_RULE_IDS: readonly string[] = UI_RULES.filter((rule) => rule.detector === "semantic").map(
  (rule) => rule.id,
)

