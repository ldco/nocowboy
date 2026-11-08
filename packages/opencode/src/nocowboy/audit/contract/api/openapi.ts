/**
 * OpenAPI / Swagger adapter.
 *
 * The spec is the API contract, so the checks here are contract checks: every
 * request and response has a schema, a collection endpoint is paginated, a
 * create endpoint is idempotent, errors have a shape, write bodies cannot be
 * mass-assigned, request content types are concrete, and the spec declares a
 * version. When a baseline spec is present the adapter also proves backward
 * compatibility.
 *
 * A spec that cannot be parsed is a coverage hole, never a clean result: the
 * adapter returns a `parseError` and the caller reports the style `unchecked`.
 */

import { load } from "js-yaml"
import { createFinding, type AuditFinding } from "../../finding"
import { baseName, extensionOf, lineAt, type SourceFile } from "../domain/source"

export const OPENAPI_RULE_IDS = {
  missingSchema: "api/openapi-missing-schema",
  breakingChange: "api/breaking-change",
  unversioned: "api/unversioned",
  contentType: "api/content-type",
  massAssignment: "api/mass-assignment",
  missingPagination: "api/rest-missing-pagination",
  missingIdempotency: "api/rest-missing-idempotency",
  errorShape: "api/rest-error-shape",
} as const

type OpenApiRuleId = (typeof OPENAPI_RULE_IDS)[keyof typeof OPENAPI_RULE_IDS]

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const HTTP_METHODS: ReadonlySet<string> = new Set(["get", "post", "put", "patch", "delete", "options", "head", "trace"])

const PAGINATION_PARAMS: ReadonlySet<string> = new Set([
  "limit",
  "offset",
  "page",
  "page_size",
  "pagesize",
  "per_page",
  "perpage",
  "cursor",
  "skip",
  "top",
  "after",
  "before",
])

type JsonObject = Record<string, unknown>

interface OpenApiOperation {
  path: string
  method: string
  /** 1-based line of the path key. */
  line: number
  operation: JsonObject
  pathItem: JsonObject
  spec: JsonObject
}

interface ParsedOpenApi {
  path: string
  source: string
  spec: JsonObject
  /** Spec version label (`3.0.3`, `2.0`); empty when undeclared. */
  version: string
}

interface OpenApiParseFailure {
  path: string
  reason: string
}

interface OpenApiScan {
  specs: ParsedOpenApi[]
  failures: OpenApiParseFailure[]
  findings: AuditFinding[]
  /** Baseline specs that were usable for a breaking-change comparison. */
  baselines: string[]
}

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function asObject(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}

function isOpenApiPath(path: string): boolean {
  const base = baseName(path).toLowerCase()
  const extension = extensionOf(path)
  if (!["json", "yaml", "yml"].includes(extension)) return false
  return (
    base === `openapi.${extension}` ||
    base === `swagger.${extension}` ||
    base.endsWith(`.openapi.${extension}`) ||
    base.startsWith("openapi.") ||
    base.startsWith("swagger.")
  )
}

/** A spec is recognised by its path or by a top-level version marker. */
function looksLikeOpenApi(path: string, source: string): boolean {
  if (isOpenApiPath(path)) return true
  return /^\s*["']?(?:openapi|swagger)["']?\s*[:=]/m.test(source)
}

function parse(text: string, path: string): { spec?: JsonObject; reason?: string } {
  const extension = extensionOf(path)
  try {
    const parsed: unknown = extension === "json" ? JSON.parse(text) : load(text)
    if (!isObject(parsed)) return { reason: "the document root is not an object" }
    return { spec: parsed }
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) }
  }
}

export function parseOpenApi(file: SourceFile): { spec?: ParsedOpenApi; failure?: OpenApiParseFailure } {
  const result = parse(file.source, file.path)
  if (!result.spec) return { failure: { path: file.path, reason: result.reason ?? "unparseable" } }
  const info = asObject(result.spec.info)
  const version =
    typeof result.spec.openapi === "string"
      ? result.spec.openapi
      : typeof result.spec.swagger === "string"
        ? result.spec.swagger
        : ""
  return {
    spec: {
      path: file.path,
      source: file.source,
      spec: result.spec,
      version: version || (info && typeof info.version === "string" ? info.version : ""),
    },
  }
}

function titleLine(source: string, path: string): number {
  const quoted = `"${path}"`
  return lineAt(source, Math.max(0, source.indexOf(quoted) === -1 ? source.indexOf(path) : source.indexOf(quoted)))
}

/** Every operation in a spec, with the path item merged in. */
function openApiOperations(spec: ParsedOpenApi): OpenApiOperation[] {
  const paths = asObject(spec.spec.paths)
  if (!paths) return []
  const operations: OpenApiOperation[] = []
  for (const [path, rawItem] of Object.entries(paths)) {
    const pathItem = asObject(rawItem)
    if (!pathItem) continue
    for (const [method, rawOperation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue
      const operation = asObject(rawOperation)
      if (!operation) continue
      operations.push({
        path,
        method: method.toLowerCase(),
        line: titleLine(spec.source, path),
        operation,
        pathItem,
        spec: spec.spec,
      })
    }
  }
  return operations
}

function parameters(operation: OpenApiOperation): JsonObject[] {
  const values: JsonObject[] = []
  for (const container of [operation.pathItem, operation.operation]) {
    const list = container.parameters
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const entry = asObject(raw)
      if (entry) values.push(entry)
    }
  }
  return values
}

function paramName(parameter: JsonObject): string {
  return typeof parameter.name === "string" ? parameter.name.toLowerCase() : ""
}

function schemaOf(value: unknown): JsonObject | undefined {
  const object = asObject(value)
  if (!object) return undefined
  return asObject(object.schema)
}

function mediaContent(container: JsonObject | undefined): JsonObject | undefined {
  const content = asObject(container?.content)
  return content
}

function objectSchema(schema: JsonObject | undefined): JsonObject | undefined {
  if (!schema) return undefined
  if (schema.$ref !== undefined) return undefined
  return schema
}

function hasConcreteSchema(media: unknown): boolean {
  const mediaObject = asObject(media)
  if (!mediaObject) return false
  const schema = schemaOf(mediaObject)
  if (!schema) return false
  return Object.keys(schema).length > 0
}

function responseSchemas(operation: OpenApiOperation): Array<{ status: string; schema?: JsonObject; hasContent: boolean }> {
  const responses = asObject(operation.operation.responses)
  if (!responses) return []
  const out: Array<{ status: string; schema?: JsonObject; hasContent: boolean }> = []
  for (const [status, rawResponse] of Object.entries(responses)) {
    const response = asObject(rawResponse)
    if (!response) continue
    const content = mediaContent(response)
    const first = content ? Object.values(content)[0] : undefined
    out.push({ status, schema: schemaOf(asObject(first)), hasContent: content !== undefined })
  }
  return out
}

function isSuccess(status: string): boolean {
  return status.startsWith("2")
}

function isErrorStatus(status: string): boolean {
  return status.startsWith("4") || status.startsWith("5")
}

interface OpenApiCheckOptions {
  /** Baseline spec for the breaking-change check; omitted disables it. */
  baseline?: ParsedOpenApi
}

function finding(
  ruleId: OpenApiRuleId,
  operation: { path: string; line: number },
  message: string,
  evidence: readonly string[],
  symbol?: string,
): AuditFinding {
  return createFinding({
    language: "any",
    ruleId,
    ruleVersion: RULE_VERSION,
    severity: "warning",
    confidence: "hypothesis",
    detector: "deterministic",
    path: operation.path,
    line: Math.max(1, operation.line),
    evidence: [...evidence],
    repro: REPRO,
    message,
    symbol: symbol ?? `${ruleId}:${operation.path}`,
  })
}

/** Structural contract checks for one spec. */
export function checkOpenApiSpec(spec: ParsedOpenApi, options: OpenApiCheckOptions = {}): AuditFinding[] {
  const findings: AuditFinding[] = []
  const emit = (ruleId: OpenApiRuleId, op: OpenApiOperation, message: string, evidence: string[]): void => {
    findings.push(
      finding(
        ruleId,
        { path: spec.path, line: op.line },
        message,
        [`${op.method.toUpperCase()} ${op.path}`, ...evidence],
        `${ruleId}:${op.method}:${op.path}`,
      ),
    )
  }

  const info = asObject(spec.spec.info)
  const infoVersion = info && typeof info.version === "string" ? info.version.trim() : ""
  if (!infoVersion || infoVersion === "0.0.0") {
    findings.push(
      finding(OPENAPI_RULE_IDS.unversioned, { path: spec.path, line: 1 }, "the API spec declares no version", [
        `info.version: ${infoVersion || "missing"}`,
        `spec: ${spec.path}`,
      ]),
    )
  }

  for (const op of openApiOperations(spec)) {
    // ── request/response schemas ──────────────────────────────────────────
    const requestBody = asObject(op.operation.requestBody)
    if (requestBody) {
      const content = mediaContent(requestBody)
      if (!content || Object.keys(content).length === 0) {
        emit(OPENAPI_RULE_IDS.missingSchema, op, "request body has no content type", ["requestBody.content is empty"])
      } else {
        for (const [mediaType, media] of Object.entries(content)) {
          if (mediaType === "*/*") {
            emit(OPENAPI_RULE_IDS.contentType, op, "request body accepts any content type", [`content: ${mediaType}`])
          }
          if (!hasConcreteSchema(media)) {
            emit(OPENAPI_RULE_IDS.missingSchema, op, `request body (${mediaType}) has no schema`, [
              `requestBody.content.${mediaType}.schema is missing or empty`,
            ])
          }
        }
      }
    }
    for (const response of responseSchemas(op)) {
      if (!isSuccess(response.status) || response.status === "204" || response.status === "304") continue
      if (!response.hasContent || !response.schema) {
        emit(OPENAPI_RULE_IDS.missingSchema, op, `response ${response.status} has no schema`, [
          `responses.${response.status} has no content schema`,
        ])
      }
    }

    // ── error shape ───────────────────────────────────────────────────────
    const errors = responseSchemas(op).filter((entry) => isErrorStatus(entry.status))
    if (errors.length === 0) {
      emit(OPENAPI_RULE_IDS.errorShape, op, "operation declares no 4xx/5xx response", [
        "responses contains no error status",
      ])
    } else {
      for (const error of errors) {
        if (error.hasContent && error.schema) continue
        emit(OPENAPI_RULE_IDS.errorShape, op, `error response ${error.status} has no schema`, [
          `responses.${error.status} has no body shape`,
        ])
      }
    }

    // ── pagination on a collection GET ────────────────────────────────────
    if (op.method === "get" && !op.path.includes("{")) {
      const success = responseSchemas(op).find((entry) => entry.status === "200" || entry.status === "2XX")
      const schema = success ? objectSchema(success.schema) : undefined
      const isCollection =
        schema !== undefined &&
        (schema.type === "array" ||
          (schema.type === "object" &&
            isObject(schema.properties) &&
            Object.values(schema.properties).some((property) => isObject(property) && property.type === "array")))
      const paginated = parameters(op).some((parameter) => PAGINATION_PARAMS.has(paramName(parameter)))
      if (isCollection && !paginated) {
        emit(OPENAPI_RULE_IDS.missingPagination, op, "collection endpoint has no pagination parameter", [
          "response schema is an array or contains one",
          `parameters: ${parameters(op).map(paramName).filter(Boolean).join(", ") || "none"}`,
        ])
      }
    }

    // ── idempotency on a create ───────────────────────────────────────────
    if (op.method === "post") {
      const created = responseSchemas(op).some((entry) => entry.status === "201")
      const idempotent = parameters(op).some((parameter) => paramName(parameter) === "idempotency-key")
      if (created && !idempotent) {
        emit(OPENAPI_RULE_IDS.missingIdempotency, op, "create endpoint has no Idempotency-Key parameter", [
          "responses include 201",
          "parameters contain no Idempotency-Key header",
        ])
      }
    }

    // ── mass assignment on a write body ───────────────────────────────────
    if (["post", "put", "patch"].includes(op.method) && requestBody) {
      const content = mediaContent(requestBody)
      for (const [mediaType, media] of Object.entries(content ?? {})) {
        const schema = schemaOf(asObject(media))
        if (!schema) continue
        const open = schema.additionalProperties === true
        const emptyObject = schema.type === "object" && !isObject(schema.properties)
        if (open || emptyObject) {
          emit(
            OPENAPI_RULE_IDS.massAssignment,
            op,
            "write body accepts arbitrary properties (mass assignment)",
            [
              `requestBody.content.${mediaType}.schema`,
              open ? "additionalProperties: true" : "object schema declares no properties",
            ],
          )
        }
      }
    }
  }

  if (options.baseline) {
    findings.push(...breakingChanges(spec, options.baseline))
  }
  return findings
}

interface FlatProperty {
  path: string
  type: string
  required: boolean
}

function resolveSchema(spec: JsonObject, schema: JsonObject | undefined, depth = 0): JsonObject | undefined {
  if (!schema) return undefined
  if (depth > 8) return schema
  const ref = schema.$ref
  if (typeof ref !== "string" || !ref.startsWith("#/")) return schema
  let current: unknown = spec
  for (const segment of ref.slice(2).split("/")) {
    if (!isObject(current)) return schema
    current = current[segment.replace(/~1/g, "/").replace(/~0/g, "~")]
  }
  return isObject(current) ? resolveSchema(spec, current, depth + 1) : schema
}

function responseProperties(operation: OpenApiOperation, status: string): Map<string, FlatProperty> {
  const responses = asObject(operation.operation.responses)
  const response = responses ? asObject(responses[status]) : undefined
  if (!response) return new Map()
  const content = mediaContent(response)
  const media = content ? asObject(Object.values(content)[0]) : undefined
  let schema = resolveSchema(operation.spec, schemaOf(media))
  // A collection response carries its shape in `items`; comparing the array
  // wrapper alone would report no property change at all.
  if (schema?.type === "array") schema = resolveSchema(operation.spec, asObject(schema.items))
  const properties = isObject(schema?.properties) ? schema.properties : undefined
  if (!properties) return new Map()
  const required = Array.isArray(schema?.required) ? schema.required.filter((entry): entry is string => typeof entry === "string") : []
  const out = new Map<string, FlatProperty>()
  for (const [name, raw] of Object.entries(properties)) {
    const property = asObject(raw)
    if (!property) continue
    out.set(name, {
      path: name,
      type: typeof property.type === "string" ? property.type : typeof property.$ref === "string" ? property.$ref : "object",
      required: required.includes(name),
    })
  }
  return out
}

function requestRequired(operation: OpenApiOperation): Set<string> {
  const requestBody = asObject(operation.operation.requestBody)
  const content = mediaContent(requestBody)
  const media = content ? asObject(Object.values(content)[0]) : undefined
  const schema = resolveSchema(operation.spec, schemaOf(media))
  const required = Array.isArray(schema?.required) ? schema.required : []
  return new Set(required.filter((entry): entry is string => typeof entry === "string"))
}

/**
 * Backward-compatibility check against a baseline spec.
 *
 * Only removals and newly-required inputs are breaking: an added optional field
 * or a new endpoint is compatible. The check is structural and deterministic;
 * it does not claim to understand runtime semantics.
 */
export function breakingChanges(current: ParsedOpenApi, baseline: ParsedOpenApi): AuditFinding[] {
  const findings: AuditFinding[] = []
  const currentOps = new Map(openApiOperations(current).map((op) => [`${op.method} ${op.path}`, op]))
  const baselineOps = openApiOperations(baseline)
  const emit = (op: OpenApiOperation, message: string, evidence: string[]): void => {
    findings.push(
      finding(
        OPENAPI_RULE_IDS.breakingChange,
        { path: current.path, line: op.line },
        message,
        [`baseline: ${baseline.path}`, ...evidence],
        `${OPENAPI_RULE_IDS.breakingChange}:${op.method}:${op.path}:${message}`,
      ),
    )
  }
  for (const baselineOp of baselineOps) {
    const key = `${baselineOp.method} ${baselineOp.path}`
    const currentOp = currentOps.get(key)
    if (!currentOp) {
      findings.push(
        finding(
          OPENAPI_RULE_IDS.breakingChange,
          { path: current.path, line: 1 },
          `endpoint ${key} was removed`,
          [`baseline declares ${key}`, `current spec has no such operation`],
          `${OPENAPI_RULE_IDS.breakingChange}:removed:${key}`,
        ),
      )
      continue
    }
    const baselineSuccess = responseSchemas(baselineOp).filter((entry) => isSuccess(entry.status))
    for (const response of baselineSuccess) {
      const after = responseSchemas(currentOp).find((entry) => entry.status === response.status)
      if (!after) {
        emit(currentOp, `response ${response.status} was removed`, [`baseline response ${response.status}`])
        continue
      }
      const before = responseProperties(baselineOp, response.status)
      const now = responseProperties(currentOp, response.status)
      for (const [name, property] of before) {
        const next = now.get(name)
        if (!next) {
          emit(currentOp, `response property \`${name}\` was removed`, [`response ${response.status}.${name}`])
          continue
        }
        if (next.type !== property.type) {
          emit(currentOp, `response property \`${name}\` changed type`, [
            `response ${response.status}.${name}: ${property.type} -> ${next.type}`,
          ])
        }
      }
    }
    const baselineRequest = requestRequired(baselineOp)
    const currentRequest = requestRequired(currentOp)
    for (const name of currentRequest) {
      if (baselineRequest.has(name)) continue
      emit(currentOp, `request field \`${name}\` became required`, [`requestBody.required gained ${name}`])
    }
  }
  return findings
}

/** Parse and check every spec in a file set. */
export function scanOpenApi(
  files: readonly SourceFile[],
  options: { baselineFiles?: readonly SourceFile[] } = {},
): OpenApiScan {
  const specs: ParsedOpenApi[] = []
  const failures: OpenApiParseFailure[] = []
  for (const file of files) {
    if (!looksLikeOpenApi(file.path, file.source)) continue
    if (isBaselineSpec(file.path)) continue
    const parsed = parseOpenApi(file)
    if (parsed.failure) failures.push(parsed.failure)
    if (parsed.spec) specs.push(parsed.spec)
  }
  const baselines: ParsedOpenApi[] = []
  for (const file of [...files, ...(options.baselineFiles ?? [])]) {
    if (!isBaselineSpec(file.path) && !options.baselineFiles?.includes(file)) continue
    const parsed = parseOpenApi(file)
    if (parsed.spec) baselines.push(parsed.spec)
  }
  const findings: AuditFinding[] = []
  const usedBaselines: string[] = []
  for (const spec of specs) {
    const baseline = baselines.find((candidate) => dirOf(candidate.path) === dirOf(spec.path))
    if (baseline) usedBaselines.push(baseline.path)
    findings.push(...checkOpenApiSpec(spec, baseline ? { baseline } : {}))
  }
  return { specs, failures, findings, baselines: usedBaselines }
}

function dirOf(path: string): string {
  const normalized = path.replace(/\\/g, "/")
  const index = normalized.lastIndexOf("/")
  return index === -1 ? "" : normalized.slice(0, index)
}

/** A baseline spec is a spec a current spec is compared against. */
function isBaselineSpec(path: string): boolean {
  const base = baseName(path).toLowerCase()
  return base.includes(".baseline.") || base.includes("-baseline.") || base.includes(".previous.")
}
