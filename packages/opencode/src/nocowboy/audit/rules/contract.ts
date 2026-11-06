/**
 * Contract-drift rules.
 *
 * RENAR rule 2: when code and contract disagree, the contract wins — so a
 * disagreement must be visible. This module checks the contracts the harness
 * actually keeps:
 *
 *   - tool ↔ handler ↔ permission (TypeScript registry adapter);
 *   - event emit ↔ subscriber (TypeScript registry adapter, with allowlist);
 *   - command and skill registry entry ↔ file;
 *   - roadmap `verify` runnability (the 2026-11-06 hole);
 *   - Python FastAPI body schemas;
 *   - Go handlers that no routing call registers;
 *   - manifest local references that point at nothing.
 *
 * The TypeScript registry adapter is one adapter, not the model: every rule
 * consumes facts produced by an adapter under `audit/contract/`, so another
 * language adds an adapter instead of a parallel rule implementation.
 *
 * Findings are deterministic and source-derived. Where a scan cannot prove an
 * answer (a dynamic tool id, an event reference that matches no definition),
 * the adapter reports coverage instead of guessing.
 */

import {
  createFinding,
  dedupeFindings,
  type AuditFinding,
  type FindingDetector,
  type FindingSeverity,
} from "../finding"
import { CONTRACT_ALLOWLIST, createAllowlist, type ContractAllowlistEntry } from "../contract/allowlist"
import { loadContractTree, type ContractTree } from "../contract/files"
import { analyzeTypeScriptContracts } from "../contract/typescript"
import { analyzeRoadmap } from "../contract/roadmap"
import { analyzePythonRoutes, routeRequiresSchema } from "../contract/python"
import { analyzeGoHandlers } from "../contract/go"
import { analyzeManifests } from "../contract/manifests"

/** Contract rules are language-independent; their findings name the adapter language. */
const CONTRACT_LANGUAGE = "any"
const CONTRACT_RULE_VERSION = "1.0.0"
const CONTRACT_REPRO = "bun scripts/contract-audit.ts"

export const CONTRACT_RULE_IDS = {
  toolPermission: "contract/tool-permission",
  eventSubscriber: "contract/event-subscriber",
  commandRegistry: "contract/command-registry",
  roadmapVerify: "contract/roadmap-verify",
  pythonRouteWithoutSchema: "contract/python-route-without-schema",
  goHandlerNotRegistered: "contract/go-handler-not-registered",
  manifestMissingLocalTarget: "contract/manifest-missing-local-target",
} as const

type ContractRuleId = (typeof CONTRACT_RULE_IDS)[keyof typeof CONTRACT_RULE_IDS]

/** Structural twin of `AuditRule`, kept local so this module does not import
 *  the registry back and create an import cycle in the graph audit. */
interface ContractRuleDescriptor {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

function rule(id: ContractRuleId, scope: string): ContractRuleDescriptor {
  return {
    language: CONTRACT_LANGUAGE,
    id,
    version: CONTRACT_RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
  }
}

/** Registry entries. Appended to `CORE_RULES`; never rewritten in place. */
export const CONTRACT_RULES: readonly ContractRuleDescriptor[] = [
  rule(
    CONTRACT_RULE_IDS.toolPermission,
    "registered tools ↔ permission entries ↔ execute handlers, in both directions",
  ),
  rule(CONTRACT_RULE_IDS.eventSubscriber, "bus events: publish ↔ subscribe, in both directions"),
  rule(
    CONTRACT_RULE_IDS.commandRegistry,
    "command and skill registry entries ↔ their files, in both directions",
  ),
  rule(
    CONTRACT_RULE_IDS.roadmapVerify,
    "completed roadmap items: non-empty, runnable verify directives",
  ),
  rule(CONTRACT_RULE_IDS.pythonRouteWithoutSchema, "FastAPI routes accepting a body with no schema parameter"),
  rule(CONTRACT_RULE_IDS.goHandlerNotRegistered, "http.ResponseWriter handlers absent from every routing call"),
  rule(CONTRACT_RULE_IDS.manifestMissingLocalTarget, "manifest local path references that do not exist"),
]

interface ContractAuditOptions {
  /** Overrides the reviewed list; tests use it to prove suppression. */
  allowlist?: readonly ContractAllowlistEntry[]
}

interface ContractCoverage {
  files: number
  tools: number
  permissions: number
  events: number
  commands: number
  skills: number
  manifests: number
  roadmapFeatures: number
  /** References the adapters could not resolve; never turned into findings. */
  unresolved: string[]
  /** Findings suppressed by a justified allowlist entry. */
  allowed: string[]
  /** Roadmap files the adapter could not parse. */
  parseErrors: string[]
}

interface ContractAuditResult {
  root: string
  findings: AuditFinding[]
  coverage: ContractCoverage
}

interface Emit {
  ruleId: ContractRuleId
  target: string
  severity: FindingSeverity
  message: string
  language: string
  path: string
  line: number
  evidence: string[]
  symbol?: string
}

function build(tree: ContractTree, options: ContractAuditOptions): ContractAuditResult {
  const allow = createAllowlist(options.allowlist ?? CONTRACT_ALLOWLIST)
  const findings: AuditFinding[] = []
  const allowed: string[] = []
  const unresolved: string[] = []

  const emit = (finding: Emit): void => {
    if (allow(finding.ruleId, finding.target)) {
      allowed.push(`${finding.ruleId}\u0000${finding.target}`)
      return
    }
    findings.push(
      createFinding({
        language: finding.language,
        ruleId: finding.ruleId,
        ruleVersion: CONTRACT_RULE_VERSION,
        severity: finding.severity,
        confidence: "confirmed",
        detector: "deterministic",
        path: finding.path,
        line: finding.line,
        symbol: finding.symbol ?? finding.target,
        evidence: finding.evidence,
        repro: CONTRACT_REPRO,
        message: finding.message,
      }),
    )
  }

  const typescript = analyzeTypeScriptContracts(tree)
  const python = analyzePythonRoutes(tree)
  const go = analyzeGoHandlers(tree)
  const manifests = analyzeManifests(tree)
  const roadmap = analyzeRoadmap(tree)
  unresolved.push(...typescript.events.unresolved, ...roadmap.parseErrors)

  // ── tool ↔ handler ↔ permission ────────────────────────────────────────
  const permissionNames = new Set(typescript.permissions.map((permission) => permission.name))
  const usedPermissions = new Set<string>()
  for (const tool of typescript.tools) {
    if (!tool.id) {
      unresolved.push(`${tool.path}:${tool.line} tool id expression ${tool.rawId}`)
      continue
    }
    if (!tool.hasHandler) {
      emit({
        ruleId: CONTRACT_RULE_IDS.toolPermission,
        target: tool.id,
        symbol: `${tool.id}:handler`,
        severity: "error",
        message: `tool \`${tool.id}\` is registered without an execute handler`,
        language: "typescript",
        path: tool.path,
        line: tool.line,
        evidence: [`Tool.define(${tool.rawId}) has no execute member`, `registry: ${tool.path}:${tool.line}`],
      })
    }
    const permission = typescript.toolPermissions[tool.id] ?? tool.id
    usedPermissions.add(permission)
    if (!permissionNames.has(permission)) {
      emit({
        ruleId: CONTRACT_RULE_IDS.toolPermission,
        target: tool.id,
        symbol: `${tool.id}:permission`,
        severity: "critical",
        message: `tool \`${tool.id}\` has no permission entry \`${permission}\``,
        language: "typescript",
        path: tool.path,
        line: tool.line,
        evidence: [
          `tool \`${tool.id}\` is registered in ${tool.path}:${tool.line}`,
          `permission contract \`${typescript.permissionSource ?? "missing"}\` has no \`${permission}\``,
        ],
      })
    }
  }
  for (const permission of typescript.permissions) {
    if (usedPermissions.has(permission.name)) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.toolPermission,
      target: permission.name,
      symbol: `${permission.name}:permission`,
      severity: "warning",
      message: `permission entry \`${permission.name}\` has no registered tool`,
      language: "typescript",
      path: permission.path,
      line: permission.line,
      evidence: [`permission contract declares \`${permission.name}\``],
    })
  }

  // ── event emit ↔ subscriber ────────────────────────────────────────────
  const definitionByType = new Map(typescript.events.definitions.map((definition) => [definition.type, definition]))
  const emitsByType = new Map<string, typeof typescript.events.emits>()
  for (const reference of typescript.events.emits) {
    const list = emitsByType.get(reference.type) ?? []
    list.push(reference)
    emitsByType.set(reference.type, list)
  }
  const subscribersByType = new Map<string, typeof typescript.events.subscribers>()
  for (const reference of typescript.events.subscribers) {
    const list = subscribersByType.get(reference.type) ?? []
    list.push(reference)
    subscribersByType.set(reference.type, list)
  }
  for (const [type, emits] of emitsByType) {
    if ((subscribersByType.get(type) ?? []).length > 0) continue
    const definition = definitionByType.get(type)
    const first = emits[0]
    if (!first) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.eventSubscriber,
      target: type,
      symbol: `${type}:emit`,
      severity: "warning",
      message: `event \`${type}\` is published with no subscriber`,
      language: "typescript",
      path: first.path,
      line: first.line,
      evidence: [
        `defined at ${definition?.path ?? "unknown"}:${definition?.line ?? 1}`,
        ...emits.map((reference) => `published at ${reference.path}:${reference.line}`),
      ],
    })
  }
  for (const [type, subscribers] of subscribersByType) {
    if ((emitsByType.get(type) ?? []).length > 0) continue
    const definition = definitionByType.get(type)
    const first = subscribers[0]
    if (!first) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.eventSubscriber,
      target: type,
      symbol: `${type}:subscriber`,
      severity: "warning",
      message: `event \`${type}\` has a subscriber but nothing publishes it`,
      language: "typescript",
      path: first.path,
      line: first.line,
      evidence: [
        `defined at ${definition?.path ?? "unknown"}:${definition?.line ?? 1}`,
        ...subscribers.map((reference) => `subscribed at ${reference.path}:${reference.line}`),
      ],
    })
  }

  // ── command registry ───────────────────────────────────────────────────
  for (const entry of typescript.commands.entries) {
    if (entry.resolved) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.commandRegistry,
      target: entry.name,
      symbol: `${entry.name}:command-entry`,
      severity: "error",
      message: `command registry entry \`${entry.name}\` points at a missing file \`${entry.specifier}\``,
      language: "typescript",
      path: entry.path,
      line: entry.line,
      evidence: [`import resolves to no file under ${entry.path}`],
    })
  }
  for (const file of typescript.commands.files) {
    emit({
      ruleId: CONTRACT_RULE_IDS.commandRegistry,
      target: file.name,
      symbol: `${file.path}#${file.name}:command-file`,
      severity: "warning",
      message: `command file \`${file.path}\` exports \`${file.name}\` but the registry never imports it`,
      language: "typescript",
      path: file.path,
      line: file.line,
      evidence: [`registry: ${typescript.commands.registryPath ?? "missing"}`],
    })
  }

  // ── skill registry ─────────────────────────────────────────────────────
  for (const entry of typescript.skills.entries) {
    if (!entry.specifier || entry.resolved) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.commandRegistry,
      target: entry.name,
      symbol: `${entry.name}:skill-entry`,
      severity: "error",
      message: `skill \`${entry.name}\` imports a missing content file \`${entry.specifier}\``,
      language: "typescript",
      path: entry.path,
      line: entry.line,
      evidence: [`import resolves to no file under ${entry.path}`],
    })
  }
  for (const file of typescript.skills.files) {
    emit({
      ruleId: CONTRACT_RULE_IDS.commandRegistry,
      target: file.path,
      symbol: `${file.path}:skill-file`,
      severity: "warning",
      message: `skill file \`${file.path}\` is not registered in BUILTIN_SKILLS`,
      language: "typescript",
      path: file.path,
      line: 1,
      evidence: [`registry: ${typescript.skills.registryPath ?? "missing"}`],
    })
  }

  // ── roadmap verify ─────────────────────────────────────────────────────
  for (const feature of roadmap.features) {
    if (feature.runnable === 0) {
      emit({
        ruleId: CONTRACT_RULE_IDS.roadmapVerify,
        target: feature.id,
        symbol: `${feature.id}:empty-verify`,
        severity: "critical",
        message: `roadmap item \`${feature.id}\` is ${feature.status} with no runnable verify directive`,
        language: "roadmap",
        path: feature.path,
        line: feature.line,
        evidence: [`status: ${feature.status}`, "verify is empty or has no runnable directive"],
      })
      continue
    }
    for (const directive of feature.directives) {
      if (!directive.problem) continue
      emit({
        ruleId: CONTRACT_RULE_IDS.roadmapVerify,
        target: `${feature.id}:${directive.label}`,
        symbol: `${feature.id}:${directive.label}`,
        severity: "error",
        message: `roadmap item \`${feature.id}\` verify directive cannot run: ${directive.problem}`,
        language: "roadmap",
        path: feature.path,
        line: feature.line,
        evidence: [`directive: ${directive.label}`, directive.problem],
      })
    }
  }

  // ── Python routes ──────────────────────────────────────────────────────
  for (const route of python) {
    if (!routeRequiresSchema(route.method) || route.hasSchema) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.pythonRouteWithoutSchema,
      target: route.handler,
      severity: "warning",
      message: `FastAPI route ${route.method.toUpperCase()} ${route.route} handler \`${route.handler}\` has no body schema`,
      language: "python",
      path: route.path,
      line: route.line,
      evidence: [`@…${route.method}("${route.route}")`, `handler signature declares no body model`],
    })
  }

  // ── Go handlers ────────────────────────────────────────────────────────
  for (const handler of go) {
    if (handler.registered) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.goHandlerNotRegistered,
      target: handler.name,
      severity: "warning",
      message: `Go handler \`${handler.name}\` is not registered by any routing call`,
      language: "go",
      path: handler.path,
      line: handler.line,
      evidence: [`func ${handler.name}(w http.ResponseWriter, …)`, "no HandleFunc/Handle/router method names it"],
    })
  }

  // ── manifest local references ──────────────────────────────────────────
  for (const reference of manifests.references) {
    if (reference.exists) continue
    emit({
      ruleId: CONTRACT_RULE_IDS.manifestMissingLocalTarget,
      target: reference.reference,
      severity: "error",
      message: `manifest local reference \`${reference.reference}\` resolves to a missing path \`${reference.resolved}\``,
      language: reference.language,
      path: reference.manifest,
      line: reference.line,
      evidence: [`declared in ${reference.manifest}:${reference.line}`, `resolved: ${reference.resolved}`],
    })
  }

  const sorted = dedupeFindings(findings).sort(
    (a, b) =>
      a.ruleId.localeCompare(b.ruleId) ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      a.id.localeCompare(b.id),
  )

  return {
    root: tree.root,
    findings: sorted,
    coverage: {
      files: tree.paths.length,
      tools: typescript.tools.length,
      permissions: typescript.permissions.length,
      events: typescript.events.definitions.length,
      commands: typescript.commands.entries.length,
      skills: typescript.skills.entries.length,
      manifests: manifests.manifests,
      roadmapFeatures: roadmap.features.length,
      unresolved,
      allowed,
      parseErrors: roadmap.parseErrors,
    },
  }
}

/** Run every contract rule over a repository root. */
export function runContractAudit(root: string, options: ContractAuditOptions = {}): ContractAuditResult {
  return build(loadContractTree(root), options)
}

/** Human-readable summary for the CLI script and tests. */
export function renderContractAuditText(result: ContractAuditResult): string {
  const lines = [
    `contract audit: ${result.coverage.files} file(s)`,
    `tools: ${result.coverage.tools}, permissions: ${result.coverage.permissions}, events: ${result.coverage.events}`,
    `commands: ${result.coverage.commands}, skills: ${result.coverage.skills}, manifests: ${result.coverage.manifests}`,
    `roadmap features: ${result.coverage.roadmapFeatures}`,
    `findings: ${result.findings.length}`,
    `allowed: ${result.coverage.allowed.length}`,
    `unresolved references: ${result.coverage.unresolved.length}`,
  ]
  for (const finding of result.findings) {
    lines.push(`  ${finding.severity} ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
  }
  return lines.join("\n")
}
