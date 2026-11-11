/**
 * API audit domain.
 *
 * One adapter per API style — REST (OpenAPI + route registrations), gRPC,
 * GraphQL, tRPC, WebSocket, webhooks — plus the cross-cutting contract checks
 * (content type, CORS, mass assignment, versioning). Each adapter is
 * deterministic and reports `hypothesis` findings: the audit proves the
 * declaration, not the runtime.
 *
 * Coverage is explicit. A detected style the audit cannot read (a parse error,
 * a SOAP/MQTT/JSON-RPC surface with no adapter) is `unchecked` and named in the
 * report; a repository with no such surface is `empty`. Neither is a pass.
 */

import { dedupeFindings, type AuditFinding } from "../finding"
import { loadContractTree, type ContractFile } from "./files"
import { renderDomainSection, type DomainSectionInput } from "../report"
import {
  CONFIG_RULE_IDS,
  scanApiConfig,
} from "./api/config"
import { GRAPHQL_RULE_IDS, scanGraphql } from "./api/graphql"
import { GRPC_RULE_IDS, scanGrpc } from "./api/grpc"
import { OPENAPI_RULE_IDS, scanOpenApi } from "./api/openapi"
import { REALTIME_RULE_IDS, scanRealtime } from "./api/realtime"
import { REST_RULE_IDS, scanRest } from "./api/routes"
import { TRPC_RULE_IDS, scanTrpc } from "./api/trpc"
import { extensionOf, normalizePath, type SourceFile } from "./domain/source"
import type { CoverageEntry, DomainResult, DomainRuleDescriptor, UnsupportedSignal } from "./domain/types"

const RULE_VERSION = "1.0.0"

/** Every API rule id, keyed so no two adapters can overwrite one another. */
const API_RULE_IDS = {
  missingSchema: OPENAPI_RULE_IDS.missingSchema,
  breakingChange: OPENAPI_RULE_IDS.breakingChange,
  unversioned: OPENAPI_RULE_IDS.unversioned,
  contentType: OPENAPI_RULE_IDS.contentType,
  massAssignment: OPENAPI_RULE_IDS.massAssignment,
  restMissingPagination: OPENAPI_RULE_IDS.missingPagination,
  restMissingIdempotency: OPENAPI_RULE_IDS.missingIdempotency,
  errorShape: OPENAPI_RULE_IDS.errorShape,
  graphqlFieldWithoutAuth: GRAPHQL_RULE_IDS.fieldWithoutAuth,
  graphqlMissingPagination: GRAPHQL_RULE_IDS.missingPagination,
  graphqlNoDepthLimit: GRAPHQL_RULE_IDS.noDepthLimit,
  graphqlIntrospection: GRAPHQL_RULE_IDS.introspection,
  grpcMissingDeadline: GRPC_RULE_IDS.missingDeadline,
  grpcMissingRetry: GRPC_RULE_IDS.missingRetry,
  routeWithoutAuth: REST_RULE_IDS.routeWithoutAuth,
  restErrorStatus: REST_RULE_IDS.errorStatus,
  trpcMutationWithoutAuth: TRPC_RULE_IDS.mutationWithoutAuth,
  trpcInputMissing: TRPC_RULE_IDS.inputMissing,
  websocketUnauthenticated: REALTIME_RULE_IDS.websocketUnauthenticated,
  websocketBackpressure: REALTIME_RULE_IDS.websocketBackpressure,
  webhookUnverified: REALTIME_RULE_IDS.webhookUnverified,
  webhookReplay: REALTIME_RULE_IDS.webhookReplay,
  corsWildcardCredentials: CONFIG_RULE_IDS.corsWildcardCredentials,
} as const

/** Stable style ids; each has a defect and a clean fixture. */
export const API_STYLES = ["rest", "grpc", "graphql", "trpc", "websocket", "webhooks"] as const
type ApiStyle = (typeof API_STYLES)[number]

const STYLE_TITLES: Record<ApiStyle, string> = {
  rest: "REST / OpenAPI",
  grpc: "gRPC",
  graphql: "GraphQL",
  trpc: "tRPC",
  websocket: "WebSocket",
  webhooks: "Webhooks",
}

function rule(id: string, scope: string, blockingEligible = false): DomainRuleDescriptor {
  return {
    language: "any",
    id,
    version: RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
    ...(blockingEligible ? { blockingEligible: true } : {}),
  }
}

/** Registry catalog for the API domain; appended to `CORE_RULES`. */
export const API_RULES: readonly DomainRuleDescriptor[] = [
  rule(API_RULE_IDS.missingSchema, "OpenAPI request/response bodies without a schema", true),
  rule(API_RULE_IDS.breakingChange, "OpenAPI spec vs baseline: removed endpoints/properties, type changes, new required input", true),
  rule(API_RULE_IDS.unversioned, "OpenAPI spec with no declared version"),
  rule(API_RULE_IDS.contentType, "OpenAPI body accepting any content type"),
  rule(API_RULE_IDS.massAssignment, "OpenAPI write body with additionalProperties or no properties"),
  rule(API_RULE_IDS.restMissingPagination, "OpenAPI collection GET without a pagination parameter"),
  rule(API_RULE_IDS.restMissingIdempotency, "OpenAPI POST create without an Idempotency-Key parameter"),
  rule(API_RULE_IDS.errorShape, "OpenAPI operation without a shaped 4xx/5xx response"),
  rule(API_RULE_IDS.graphqlFieldWithoutAuth, "GraphQL operation field without an auth directive while the schema uses auth", true),
  rule(API_RULE_IDS.graphqlMissingPagination, "GraphQL list field without a pagination argument"),
  rule(API_RULE_IDS.graphqlNoDepthLimit, "GraphQL server without a query-depth limit"),
  rule(API_RULE_IDS.graphqlIntrospection, "GraphQL introspection enabled"),
  rule(API_RULE_IDS.grpcMissingDeadline, "gRPC client call without a deadline/timeout"),
  rule(API_RULE_IDS.grpcMissingRetry, "gRPC client without a retry policy"),
  rule(API_RULE_IDS.routeWithoutAuth, "REST route without auth middleware while the app uses an auth convention", true),
  rule(API_RULE_IDS.restErrorStatus, "REST error response sent with a 2xx status"),
  rule(API_RULE_IDS.trpcMutationWithoutAuth, "tRPC public mutation in a router with a protected-procedure convention"),
  rule(API_RULE_IDS.trpcInputMissing, "tRPC procedure without an input schema"),
  rule(API_RULE_IDS.websocketUnauthenticated, "WebSocket connection handler without authentication"),
  rule(API_RULE_IDS.websocketBackpressure, "WebSocket broadcast without a backpressure guard"),
  rule(API_RULE_IDS.webhookUnverified, "webhook endpoint without signature verification", true),
  rule(API_RULE_IDS.webhookReplay, "verified webhook endpoint without replay protection"),
  rule(API_RULE_IDS.corsWildcardCredentials, "CORS wildcard origin combined with credentials"),
]

/** Extensions the API/DB domain reads beyond the contract tree's defaults. */
const API_DB_EXTENSIONS: readonly string[] = [
  "sql",
  "prisma",
  "proto",
  "graphql",
  "gql",
  "rb",
  "cs",
  "php",
  "yaml",
  "yml",
  "json",
  "toml",
  "wsdl",
  "xml",
]

interface ApiAuditOptions {
  /** Explicit file list (tests, diff scope); defaults to the whole tree. */
  files?: readonly string[]
  /** In-memory files; when present, `root` is not walked. */
  sources?: readonly SourceFile[]
}

export interface ApiAuditResult extends DomainResult {
  styles: CoverageEntry[]
  /** Detected surfaces with no adapter (SOAP, MQTT, JSON-RPC, AMQP). */
  unsupported: UnsupportedSignal[]
  /** OpenAPI specs parsed and baselines used for a compatibility check. */
  specs: { parsed: number; failed: number; baselines: number }
  /** Rules whose clean fixture proves zero false positives. */
  blocking: readonly string[]
}

const UNSUPPORTED_MARKERS: ReadonlyArray<{ id: string; pattern: RegExp; extensions?: readonly string[] }> = [
  { id: "soap", pattern: /\b(?:wsdl|soap|SOAP)\b/i, extensions: ["wsdl", "xml"] },
  { id: "json-rpc", pattern: /"jsonrpc"\s*:|\bjsonrpc\s*:\s*["']2\.0["']/ },
  { id: "mqtt", pattern: /from\s+["']mqtt["']|require\(["']mqtt["']\)/ },
  { id: "amqp", pattern: /from\s+["']amqplib["']|require\(["']amqplib["']\)|amqp\.connect\s*\(/ },
]

function uncovered(id: string, title: string, reason: string, files: number): CoverageEntry {
  return { id, title, status: "unchecked", files, findings: 0, reason }
}

/** Analyze an in-memory file set. The test and corpus seam. */
export function analyzeApiFiles(files: readonly SourceFile[]): ApiAuditResult {
  const findings: AuditFinding[] = []
  const entries: CoverageEntry[] = []

  // ── REST / OpenAPI ──────────────────────────────────────────────────────
  const openapi = scanOpenApi(files)
  const rest = scanRest(files)
  const config = scanApiConfig(files)
  findings.push(...openapi.findings, ...rest.findings, ...config.findings)
  const restFiles = new Set<string>([
    ...openapi.specs.map((spec) => spec.path),
    ...rest.sites.map((site) => site.path),
    ...config.findings.map((finding) => finding.path),
  ])
  if (openapi.failures.length > 0) {
    entries.push(uncovered("rest", STYLE_TITLES.rest, `unparseable spec: ${openapi.failures[0]?.path ?? "unknown"}`, openapi.failures.length))
  } else if (restFiles.size > 0) {
    entries.push({
      id: "rest",
      title: STYLE_TITLES.rest,
      status: "checked",
      files: restFiles.size,
      findings: openapi.findings.length + rest.findings.length + config.findings.length,
    })
  } else {
    entries.push({ id: "rest", title: STYLE_TITLES.rest, status: "empty", files: 0, findings: 0 })
  }
  if (openapi.specs.length > 0 && openapi.baselines.length === 0) {
    entries.push(uncovered("openapi-baseline", "OpenAPI backward compatibility", "no baseline spec in the same directory", openapi.specs.length))
  }
  if (rest.sites.length > 0 && !rest.authConvention) {
    entries.push(uncovered("rest-auth", "REST route auth", "no auth middleware convention detected", rest.sites.length))
  }

  // ── GraphQL ─────────────────────────────────────────────────────────────
  const graphql = scanGraphql(files)
  findings.push(...graphql.findings)
  if (graphql.schemas.length > 0) {
    entries.push({
      id: "graphql",
      title: STYLE_TITLES.graphql,
      status: "checked",
      files: graphql.schemas.length,
      findings: graphql.findings.length,
    })
    if (!graphql.serverConfigured) {
      entries.push(uncovered("graphql-server", "GraphQL server policy", "schema present but no server config to inspect", 0))
    }
  } else {
    entries.push(
      graphql.serverConfigured
        ? uncovered("graphql", STYLE_TITLES.graphql, "server config found but no SDL schema", graphql.serverFiles.length)
        : { id: "graphql", title: STYLE_TITLES.graphql, status: "empty", files: 0, findings: 0 },
    )
  }

  // ── gRPC ────────────────────────────────────────────────────────────────
  const grpc = scanGrpc(files)
  findings.push(...grpc.findings)
  const grpcFiles = new Set<string>([...grpc.services.map((service) => service.path), ...grpc.clientFiles])
  entries.push(
    grpcFiles.size > 0
      ? {
          id: "grpc",
          title: STYLE_TITLES.grpc,
          status: "checked",
          files: grpcFiles.size,
          findings: grpc.findings.length,
        }
      : { id: "grpc", title: STYLE_TITLES.grpc, status: "empty", files: 0, findings: 0 },
  )

  // ── tRPC ────────────────────────────────────────────────────────────────
  const trpc = scanTrpc(files)
  findings.push(...trpc.findings)
  const trpcFiles = new Set(trpc.procedures.map((procedure) => procedure.path))
  if (trpcFiles.size > 0) {
    entries.push({
      id: "trpc",
      title: STYLE_TITLES.trpc,
      status: "checked",
      files: trpcFiles.size,
      findings: trpc.findings.length,
    })
    if (!trpc.protectedConvention) {
      entries.push(uncovered("trpc-auth", "tRPC procedure auth", "no protected-procedure convention detected", trpcFiles.size))
    }
  } else {
    entries.push({ id: "trpc", title: STYLE_TITLES.trpc, status: "empty", files: 0, findings: 0 })
  }

  // ── WebSocket and webhooks ──────────────────────────────────────────────
  const realtime = scanRealtime(files)
  findings.push(...realtime.findings)
  entries.push(
    realtime.websocketFiles.length > 0
      ? {
          id: "websocket",
          title: STYLE_TITLES.websocket,
          status: "checked",
          files: realtime.websocketFiles.length,
          findings: realtime.findings.filter((finding) => finding.ruleId.startsWith("api/websocket")).length,
        }
      : { id: "websocket", title: STYLE_TITLES.websocket, status: "empty", files: 0, findings: 0 },
  )
  entries.push(
    realtime.webhookFiles.length > 0
      ? {
          id: "webhooks",
          title: STYLE_TITLES.webhooks,
          status: "checked",
          files: realtime.webhookFiles.length,
          findings: realtime.findings.filter((finding) => finding.ruleId.startsWith("api/webhook")).length,
        }
      : { id: "webhooks", title: STYLE_TITLES.webhooks, status: "empty", files: 0, findings: 0 },
  )

  // ── unsupported surfaces ────────────────────────────────────────────────
  const unsupported: UnsupportedSignal[] = []
  for (const marker of UNSUPPORTED_MARKERS) {
    const matched = files.filter((file) => {
      if (marker.extensions && !marker.extensions.includes(extensionOf(file.path))) return false
      return marker.pattern.test(file.source)
    })
    if (matched.length === 0) continue
    unsupported.push({
      id: marker.id,
      reason: "detected API surface with no adapter",
      files: matched.length,
      examples: matched.slice(0, 3).map((file) => normalizePath(file.path)),
    })
  }

  return {
    findings: dedupeFindings(findings),
    coverage: { entries: entries.sort((left, right) => left.id.localeCompare(right.id)), unsupported, files: files.length },
    styles: entries.filter((entry) => (API_STYLES as readonly string[]).includes(entry.id)),
    unsupported,
    specs: {
      parsed: openapi.specs.length,
      failed: openapi.failures.length,
      baselines: openapi.baselines.length,
    },
    blocking: API_RULES.filter((entry) => entry.blockingEligible === true).map((entry) => entry.id),
  }
}

function domainFiles(root: string, options: ApiAuditOptions): SourceFile[] {
  if (options.sources) return options.sources.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const tree = loadContractTree(root, { extraExtensions: API_DB_EXTENSIONS })
  const filter = options.files ? new Set(options.files.map(normalizePath)) : undefined
  return tree.files
    .filter((file: ContractFile) => !filter || filter.has(file.path))
    .map((file: ContractFile) => ({ path: file.path, source: file.source }))
}

/** Read and analyze the API domain under `root`. */
export function runApiAudit(root: string, options: ApiAuditOptions = {}): ApiAuditResult {
  return analyzeApiFiles(domainFiles(root, options))
}

/** `api` report section, including evidence and unchecked surfaces. */
export function renderApiSection(result: ApiAuditResult): string[] {
  const input: DomainSectionInput = {
    heading: "api",
    summary: `${result.styles.filter((entry) => entry.status === "checked").length}/${result.styles.length} style(s) checked, ${result.coverage.files} file(s), ${result.findings.length} finding(s)`,
    coverage: result.coverage.entries,
    findings: result.findings,
    unsupported: result.unsupported,
    manual: [],
    blocking: result.blocking,
  }
  // A real heading plus an indented code block: the coverage map points a
  // reader at this section by name, and the plain-text layout is preserved
  // literally instead of being collapsed into one markdown paragraph.
  return ["## API", "", ...renderDomainSection(input).map((line) => `    ${line}`)]
}
