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
import { detectTaskDrift, loadTaskLinkFacts } from "../contract/task-drift"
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
  roadmapTaskDrift: "contract/roadmap-task-drift",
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
  rule(
    CONTRACT_RULE_IDS.roadmapTaskDrift,
    "roadmap items ↔ NUTAUSIK tasks: one live task, no done-before-merge, no duplicates",
  ),
  rule(CONTRACT_RULE_IDS.pythonRouteWithoutSchema, "FastAPI routes accepting a body with no schema parameter"),
  rule(CONTRACT_RULE_IDS.goHandlerNotRegistered, "http.ResponseWriter handlers absent from every routing call"),
  rule(CONTRACT_RULE_IDS.manifestMissingLocalTarget, "manifest local path references that do not exist"),
]

interface ContractAuditOptions {
  /** Overrides the reviewed list; tests use it to prove suppression. */
  allowlist?: readonly ContractAllowlistEntry[]
  /**
   * Read NUTAUSIK task-link facts for the roadmap drift rule. Defaults to true
   * for a real repository; the in-memory precision corpus sets false because it
   * has no task database and must not read the host project's.
   */
  taskLinks?: boolean
  /**
   * Where the project's NUTAUSIK board lives. Defaults to the audited root. A
   * linked git worktree shares the project's board with the main checkout —
   * its own `.nutausik/` is a fresh server database, not the project's task
   * history — so the real-repository regression names the main root while
   * auditing the worktree tree.
   */
  taskRoot?: string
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
  /** NUTAUSIK tasks inspected by the roadmap-task drift rule. */
  tasks: number
  /** References the adapters could not resolve; never turned into findings. */
  unresolved: string[]
  /** Findings suppressed by a justified allowlist entry. */
  allowed: string[]
  /** Roadmap files the adapter could not parse. */
  parseErrors: string[]
  /** Global `subscribeAll` sinks that deliver every event. */
  globalEventSubscribers: string[]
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
  const taskLinks =
    options.taskLinks === false ? { tasks: [] } : loadTaskLinkFacts(options.taskRoot ?? tree.root)
  unresolved.push(...typescript.events.unresolved, ...roadmap.parseErrors)
  // An unreadable task DB is a coverage gap, not an unresolved reference: a
  // pre-adoption schema simply has no link columns to audit.
  if (taskLinks.error) roadmap.parseErrors.push(taskLinks.error)

  // ── tool ↔ handler ↔ permission ────────────────────────────────────────
  const permissionNames = new Set(typescript.permissions.map((permission) => permission.name))
  // A permission key is live when a tool declares it inline, a tool id is the
  // key, or another registry (agent ruleset, auto-classifier) uses it.
  const usedPermissions = new Set<string>(typescript.permissionReferences)
  for (const tool of typescript.tools) {
    for (const permission of tool.permissions) usedPermissions.add(permission)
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
    // The real binding is the inline `permission: "…"` the tool asks for.
    // A tool that asks for nothing is bound by its id only when that id is a
    // declared permission key; otherwise it genuinely has no binding.
    const mapped = typescript.toolPermissions[tool.id]
    const bindings =
      tool.permissions.length > 0
        ? tool.permissions
        : mapped
          ? [mapped]
          : permissionNames.has(tool.id)
            ? [tool.id]
            : []
    for (const binding of bindings) usedPermissions.add(binding)
    if (bindings.length === 0) {
      emit({
        ruleId: CONTRACT_RULE_IDS.toolPermission,
        target: tool.id,
        symbol: `${tool.id}:permission`,
        severity: "critical",
        message: `tool \`${tool.id}\` declares no permission binding`,
        language: "typescript",
        path: tool.path,
        line: tool.line,
        evidence: [
          `tool \`${tool.id}\` is registered in ${tool.path}:${tool.line}`,
          "no inline `permission:` and the id is not a permission contract key",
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
      message: `permission entry \`${permission.name}\` has no registered tool or ruleset reference`,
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
  // A global sink (`subscribeAll` in the HTTP event log and the plugin hook)
  // is a subscriber for every event; only per-type subscriptions remain
  // meaningful when the tree has no such sink.
  const hasGlobalEventSink = typescript.events.globalSubscribers.length > 0
  for (const [type, emits] of emitsByType) {
    if (hasGlobalEventSink) continue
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

  // ── roadmap ↔ NUTAUSIK task drift ─────────────────────────────────────
  for (const drift of detectTaskDrift(roadmap.tracked, taskLinks.tasks, roadmap.archived)) {
    emit({
      ruleId: CONTRACT_RULE_IDS.roadmapTaskDrift,
      target: drift.target,
      symbol: `${drift.target}:${drift.kind}`,
      severity: drift.kind === "roadmap-without-task" ? "warning" : "error",
      message: drift.message,
      language: "roadmap",
      path: drift.path,
      line: drift.line,
      evidence: drift.evidence,
    })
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
      tasks: taskLinks.tasks.length,
      unresolved,
      allowed,
      parseErrors: roadmap.parseErrors,
      globalEventSubscribers: typescript.events.globalSubscribers,
    },
  }
}

/** Run every contract rule over an already-loaded tree (pure, no filesystem). */
export function auditContractTree(tree: ContractTree, options: ContractAuditOptions = {}): ContractAuditResult {
  return build(tree, options)
}

/** Run every contract rule over a repository root. */
export function runContractAudit(root: string, options: ContractAuditOptions = {}): ContractAuditResult {
  return auditContractTree(loadContractTree(root), options)
}

/** Human-readable summary for the CLI script and tests. */
export function renderContractAuditText(result: ContractAuditResult): string {
  const lines = [
    `contract audit: ${result.coverage.files} file(s)`,
    `tools: ${result.coverage.tools}, permissions: ${result.coverage.permissions}, events: ${result.coverage.events}`,
    `commands: ${result.coverage.commands}, skills: ${result.coverage.skills}, manifests: ${result.coverage.manifests}`,
    `roadmap features: ${result.coverage.roadmapFeatures}, tasks: ${result.coverage.tasks}`,
    `findings: ${result.findings.length}`,
    `allowed: ${result.coverage.allowed.length}`,
    `global event sinks: ${result.coverage.globalEventSubscribers.length}`,
    `unresolved references: ${result.coverage.unresolved.length}`,
  ]
  for (const finding of result.findings) {
    lines.push(`  ${finding.severity} ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
  }
  return lines.join("\n")
}
