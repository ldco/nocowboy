/**
 * TypeScript / JavaScript trust-boundary adapter.
 *
 * Detects four boundary families with the TypeScript syntax tree:
 *
 * - HTTP: Effect `HttpApiEndpoint.*` definitions, Express/Fastify/Hono style
 *   `app.post("/path", handler)` routes, and Node's `http.createServer`.
 * - IPC: Electron `ipcMain.handle/on` and Node worker `parentPort.on`.
 * - Tool args: `Tool.define(...)` definitions with a `parameters` schema.
 * - MCP: `setRequestHandler(CallToolRequestSchema, ...)` and `server.tool`.
 *
 * Schema detection is dialect-aware (`z.object`, `v.object`, `Schema.Struct`)
 * and follows chained calls (`.partial()`, `.annotate()`) so nested and partial
 * schemas are understood instead of being treated as absent. `JSON.parse` is
 * deliberately not validation: it parses bytes, it does not check shape.
 */

import * as ts from "typescript"
import type {
  BoundaryAnalysis,
  BoundaryFile,
  BoundarySchema,
  BoundarySite,
  BoundaryValidation,
} from "./types"

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "all", "route"])
const EXPRESS_RECEIVERS = new Set(["app", "router", "server", "fastify", "api"])
const INPUT_KEYS = new Set(["payload", "query", "params", "headers"])
const PERMISSIVE_NAMES = new Set([
  "z.any",
  "z.unknown",
  "v.any",
  "v.unknown",
  "Schema.Unknown",
  "Schema.Any",
  "Schema.Json",
])
const SCHEMA_PREFIXES = ["z.", "v.", "Schema."]
const VALIDATION_METHODS = new Set([
  "parse",
  "parseAsync",
  "safeParse",
  "safeParseAsync",
  "decodeUnknownSync",
  "decodeUnknownPromise",
  "decodeUnknownOption",
  "validate",
  "model_validate",
  "model_validate_json",
])

function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node)
  ts.forEachChild(node, (child) => visit(child, callback))
}

function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
}

function snippet(node: ts.Node): string {
  return (node.getText().split("\n")[0] ?? "").trim().slice(0, 200)
}

function unwrap(node: ts.Node): ts.Node {
  let current = node
  for (;;) {
    if (ts.isParenthesizedExpression(current)) current = current.expression
    else if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) {
      current = current.expression
    } else return current
  }
}

function calleeName(expr: ts.Node): string | undefined {
  const node = unwrap(expr)
  if (ts.isIdentifier(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) {
    const receiver = unwrap(node.expression)
    if (ts.isIdentifier(receiver)) return `${receiver.text}.${node.name.text}`
    return node.name.text
  }
  return undefined
}

function receiverName(expr: ts.Node): string | undefined {
  const node = unwrap(expr)
  if (ts.isIdentifier(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) return calleeName(node)
  return undefined
}

/** Root call of a schema expression, looking through method chains. */
function rootCall(expr: ts.Node): ts.CallExpression | undefined {
  let current = unwrap(expr)
  while (ts.isCallExpression(current)) {
    const callee = unwrap(current.expression)
    if (ts.isPropertyAccessExpression(callee)) {
      const inner = unwrap(callee.expression)
      if (ts.isCallExpression(inner)) {
        current = inner
        continue
      }
    }
    return current
  }
  return undefined
}

function isSchemaFactoryName(name: string | undefined): boolean {
  if (!name) return false
  if (SCHEMA_PREFIXES.some((prefix) => name.startsWith(prefix))) return true
  // A local factory such as `parameterSchema(...)` returns a schema; the repo
  // uses one for the shell tool. It is a schema source, not an absent schema.
  return /schema$/i.test(name)
}

function schemaFramework(name: string | undefined): string | undefined {
  if (!name) return undefined
  if (name.startsWith("z.")) return "zod"
  if (name.startsWith("v.")) return "valibot"
  if (name.startsWith("Schema.")) return "effect-schema"
  if (/schema$/i.test(name)) return "effect-schema"
  return undefined
}

function isPermissiveExpression(expr: ts.Node, declared: ReadonlyMap<string, BoundarySchema>): boolean {
  const node = unwrap(expr)
  if (ts.isIdentifier(node)) return declared.get(node.text)?.permissive ?? false
  if (ts.isPropertyAccessExpression(node)) {
    const direct = calleeName(node)
    if (direct && PERMISSIVE_NAMES.has(direct)) return true
  }
  const call = rootCall(node)
  if (!call) return false
  const name = calleeName(call.expression)
  if (name && PERMISSIVE_NAMES.has(name)) return true
  return false
}

/** True when `expr` is a schema (or a schema-valued reference/import). */
function isSchemaExpression(expr: ts.Node, declared: ReadonlyMap<string, BoundarySchema>): boolean {
  const node = unwrap(expr)
  if (isPermissiveExpression(node, declared)) return true
  if (ts.isIdentifier(node)) {
    if (declared.has(node.text)) return true
    // Imported schemas (`WorkspaceRoutingQuery`, `Auth.Info`) are resolved by
    // the module graph, which the deterministic rule intentionally does not
    // reimplement. A PascalCase identifier in a schema position is accepted.
    return /^[A-Z]/.test(node.text)
  }
  if (ts.isPropertyAccessExpression(node)) {
    // Delegated schema (`prompt.parameters`, `Auth.Info`, `.properties`): the
    // rule has no module graph, so a property reference in schema position is
    // accepted unless it names a known permissive schema.
    return !isPermissiveExpression(node, declared)
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.length > 0 && node.elements.every((element) => isSchemaExpression(element, declared))
  }
  if (ts.isObjectLiteralExpression(node)) {
    // An empty object literal is not a schema: it accepts any shape.
    return (
      node.properties.length > 0 &&
      node.properties.every((property) => {
        if (!ts.isPropertyAssignment(property)) return false
        return isSchemaExpression(property.initializer, declared)
      })
    )
  }
  const call = rootCall(node)
  if (!call) return false
  return isSchemaFactoryName(calleeName(call.expression))
}

function schemaExpressionName(expr: ts.Node): string | undefined {
  const node = unwrap(expr)
  if (ts.isIdentifier(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) return node.getText().split("\n")[0]?.trim()
  const call = rootCall(node)
  if (!call) return undefined
  const name = calleeName(call.expression)
  if (!name) return undefined
  const dot = name.lastIndexOf(".")
  if (dot !== -1 && VALIDATION_METHODS.has(name.slice(dot + 1))) {
    const receiver = unwrap(call.expression)
    if (ts.isPropertyAccessExpression(receiver)) return receiver.expression.getText().split("\n")[0]?.trim()
  }
  return name
}

function hasMethodChain(expr: ts.Node, method: string): boolean {
  let current = unwrap(expr)
  let found = false
  const check = (node: ts.Node) => {
    if (!ts.isCallExpression(node)) return
    const callee = unwrap(node.expression)
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === method) found = true
  }
  check(current)
  while (ts.isCallExpression(current)) {
    const callee = unwrap(current.expression)
    if (!ts.isPropertyAccessExpression(callee)) break
    check(callee.expression)
    current = unwrap(callee.expression)
  }
  return found
}

function schemaConstructorFramework(expr: ts.Node): string | undefined {
  const call = rootCall(expr)
  if (!call) return undefined
  return schemaFramework(calleeName(call.expression))
}

function nestedFields(expr: ts.Node, declaredNames: ReadonlySet<string>): string[] {
  const call = rootCall(expr)
  if (!call) return []
  const [first] = call.arguments
  if (!first) return []
  const object = unwrap(first)
  if (!ts.isObjectLiteralExpression(object)) return []
  const nested: string[] = []
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) continue
    const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined
    if (!key) continue
    const value = unwrap(property.initializer)
    if (ts.isIdentifier(value) && declaredNames.has(value.text)) {
      nested.push(key)
      continue
    }
    if (schemaConstructorFramework(value)) nested.push(key)
  }
  return nested
}

interface SchemaCandidate {
  name: string
  node: ts.VariableDeclaration
  initializer: ts.Expression
}

function schemaCandidates(file: ts.SourceFile): SchemaCandidate[] {
  const candidates: SchemaCandidate[] = []
  visit(file, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return
    if (!isSchemaFactoryName(schemaExpressionName(node.initializer))) return
    candidates.push({ name: node.name.text, node, initializer: node.initializer })
  })
  return candidates
}

function collectSchemas(file: ts.SourceFile): Map<string, BoundarySchema> {
  const candidates = schemaCandidates(file)
  const names = new Set(candidates.map((candidate) => candidate.name))
  const declared = new Map<string, BoundarySchema>()
  for (const candidate of candidates) {
    const call = rootCall(candidate.initializer)
    const framework = schemaConstructorFramework(candidate.initializer)
    if (!call || !framework) continue
    declared.set(candidate.name, {
      name: candidate.name,
      line: lineOf(file, candidate.node),
      framework,
      permissive: isPermissiveExpression(candidate.initializer, declared),
      nested: nestedFields(candidate.initializer, names),
      partial:
        hasMethodChain(candidate.initializer, "partial") ||
        calleeName(call.expression) === "v.partial" ||
        calleeName(call.expression) === "Schema.partial",
    })
  }
  return declared
}

function isValidationCall(call: ts.CallExpression, sourceText: string): boolean {
  const callee = unwrap(call.expression)
  if (!ts.isPropertyAccessExpression(callee) && !ts.isIdentifier(callee)) return false
  const text = call.getText().split("\n")[0]?.trim() ?? ""
  if (text.startsWith("JSON.parse")) return false
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.text
  if (!VALIDATION_METHODS.has(name)) return false
  if (name === "validate" && ts.isIdentifier(callee) && callee.text === "validate") return true
  if (ts.isPropertyAccessExpression(callee)) {
    const receiver = unwrap(callee.expression)
    // `JSON.parse` is parsing, not validation — even when wrapped.
    if (ts.isIdentifier(receiver) && receiver.text === "JSON") return false
    if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === "JSON") return false
  }
  return sourceText.length > 0
}

function validationsIn(file: ts.SourceFile, scope: ts.Node): BoundaryValidation[] {
  const validations: BoundaryValidation[] = []
  visit(scope, (node) => {
    if (!ts.isCallExpression(node) || !isValidationCall(node, node.getText(file))) return
    validations.push({
      schema: schemaExpressionName(unwrap(node.expression)) ?? "schema",
      line: lineOf(file, node),
      detail: snippet(node),
    })
  })
  return validations
}

function isFunctionLike(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)
}

/** Raw request input read without a schema: body/query or `request.json()`. */
function readsRawHttpInput(file: ts.SourceFile, scope: ts.Node): boolean {
  let found = false
  visit(scope, (node) => {
    if (found) return
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text
      if (["body", "query", "params", "headers"].includes(name)) {
        const receiver = node.expression.getText(file)
        if (/(^|\.)(req|request|c\.req)$/.test(receiver)) found = true
      }
      return
    }
    if (!ts.isCallExpression(node)) return
    const callee = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return
    if (!["json", "text", "formData", "arrayBuffer"].includes(callee.name.text)) return
    const receiver = callee.expression.getText(file)
    if (/(^|\.)(req|request|c\.req)$/.test(receiver)) found = true
  })
  return found
}

function readsNodeHttpInput(file: ts.SourceFile, scope: ts.Node): boolean {
  let found = false
  visit(scope, (node) => {
    if (found) return
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "on") {
        const receiver = callee.expression.getText(file)
        const [event] = node.arguments
        if (/req$/.test(receiver) && event && ts.isStringLiteralLike(event) && ["data", "end"].includes(event.text)) {
          found = true
        }
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "parse") {
        const receiver = unwrap(callee.expression)
        if (ts.isIdentifier(receiver) && receiver.text === "JSON") found = true
      }
    }
  })
  return found
}

function readsIpcPayload(file: ts.SourceFile, scope: ts.Node): boolean {
  let found = false
  visit(scope, (node) => {
    if (found) return
    if (ts.isIdentifier(node) && ["payload", "args", "arg", "data", "message"].includes(node.text)) found = true
  })
  return found && ts.isFunctionLike(scope)
}

function propertyNamed(scope: ts.Node, name: string): ts.PropertyAssignment | undefined {
  let found: ts.PropertyAssignment | undefined
  visit(scope, (node) => {
    if (found || !ts.isPropertyAssignment(node)) return
    if (ts.isIdentifier(node.name) && node.name.text === name) found = node
  })
  return found
}

function stringArgument(node: ts.Node, index = 0): string | undefined {
  if (!ts.isCallExpression(node)) return undefined
  const argument = node.arguments[index]
  if (!argument) return undefined
  const value = unwrap(argument)
  if (ts.isStringLiteralLike(value)) return value.text
  return value.getText().split("\n")[0]?.trim()
}

function siteFor(
  file: ts.SourceFile,
  path: string,
  node: ts.Node,
  input: {
    kind: BoundarySite["kind"]
    framework: string
    symbol: string
    what: string
    validated: boolean
    schema?: string
    validation?: BoundaryValidation
    reason?: string
  },
): BoundarySite {
  return {
    path,
    line: lineOf(file, node),
    language: "typescript",
    kind: input.kind,
    framework: input.framework,
    symbol: input.symbol,
    input: input.what,
    evidence: `${path}:${lineOf(file, node)} ${snippet(node)}`,
    validated: input.validated,
    ...(input.schema ? { schema: input.schema } : {}),
    ...(input.validation ? { validation: input.validation } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  }
}

function effectHttpSites(
  file: ts.SourceFile,
  path: string,
  declared: ReadonlyMap<string, BoundarySchema>,
): BoundarySite[] {
  const sites: BoundarySite[] = []
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return
    const callee = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return
    const receiver = unwrap(callee.expression)
    if (!ts.isIdentifier(receiver) || receiver.text !== "HttpApiEndpoint") return
    const method = callee.name.text
    if (!HTTP_METHODS.has(method)) return
    const options = unwrap(node.arguments[2] ?? ts.factory.createObjectLiteralExpression())
    if (!ts.isObjectLiteralExpression(options)) return
    const inputs: ts.PropertyAssignment[] = []
    for (const property of options.properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue
      if (INPUT_KEYS.has(property.name.text)) inputs.push(property)
    }
    if (inputs.length === 0) return
    const permissive = inputs.find((input) => isPermissiveExpression(input.initializer, declared))
    const unknown = inputs.find((input) => !isSchemaExpression(input.initializer, declared))
    const firstInput = inputs[0]
    const schemaName = firstInput ? schemaExpressionName(firstInput.initializer) : undefined
    sites.push(
      siteFor(file, path, node, {
        kind: "http",
        framework: "effect-httpapi",
        symbol: `${method.toUpperCase()} ${stringArgument(node, 1) ?? "endpoint"}`,
        what: inputs.map((input) => (ts.isIdentifier(input.name) ? input.name.text : "input")).join(", "),
        validated: !permissive && !unknown,
        ...(schemaName && !permissive && !unknown ? { schema: schemaName } : {}),
        ...(permissive
          ? { reason: `permissive schema at ${snippet(permissive.initializer)}` }
          : unknown
            ? { reason: `unrecognised schema at ${snippet(unknown.initializer)}` }
            : {}),
      }),
    )
  })
  return sites
}

function expressHttpSites(file: ts.SourceFile, path: string): BoundarySite[] {
  const sites: BoundarySite[] = []
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return
    const callee = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return
    const receiver = receiverName(callee.expression)
    if (!receiver || !EXPRESS_RECEIVERS.has(receiver)) return
    const method = callee.name.text
    if (!HTTP_METHODS.has(method)) return
    const [route] = node.arguments
    if (!route) return
    const routeExpr = unwrap(route)
    if (!ts.isStringLiteralLike(routeExpr)) return
    const routePath = routeExpr.text
    if (!routePath.startsWith("/")) return
    const handlers = node.arguments.slice(1).filter(isFunctionLike)
    if (handlers.length === 0) return
    const reads = handlers.some((handler) => readsRawHttpInput(file, handler))
    if (!reads) return
    const validation = handlers.flatMap((handler) => validationsIn(file, handler))[0]
    const middlewareValidation = node.arguments.slice(1).some((argument) => {
      if (!ts.isCallExpression(argument)) return false
      const name = calleeName(argument.expression)?.toLowerCase() ?? ""
      return name.includes("validate")
    })
    sites.push(
      siteFor(file, path, node, {
        kind: "http",
        framework: "express-like",
        symbol: `${method.toUpperCase()} ${routePath}`,
        what: "request body/query",
        validated: Boolean(validation) || middlewareValidation,
        ...(validation ? { schema: validation.schema, validation } : {}),
        ...(!validation && !middlewareValidation ? { reason: "request input is read without a schema parse" } : {}),
      }),
    )
  })
  return sites
}

function nodeHttpSites(file: ts.SourceFile, path: string): BoundarySite[] {
  const sites: BoundarySite[] = []
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return
    const name = calleeName(node.expression)
    if (name !== "http.createServer" && name !== "https.createServer") return
    const handler = node.arguments.find(isFunctionLike)
    if (!handler || !readsNodeHttpInput(file, handler)) return
    const validation = validationsIn(file, handler)[0]
    sites.push(
      siteFor(file, path, node, {
        kind: "http",
        framework: "node-http",
        symbol: "createServer",
        what: "HTTP request body",
        validated: Boolean(validation),
        ...(validation ? { schema: validation.schema, validation } : {}),
        ...(!validation ? { reason: "request body is parsed with JSON.parse, not a schema" } : {}),
      }),
    )
  })
  return sites
}

function ipcSites(file: ts.SourceFile, path: string): BoundarySite[] {
  const sites: BoundarySite[] = []
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return
    const callee = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return
    const receiver = receiverName(callee.expression) ?? ""
    const method = callee.name.text
    const electron = receiver === "ipcMain" && ["handle", "handleOnce", "on", "once"].includes(method)
    const worker = receiver === "parentPort" && ["on", "once"].includes(method)
    if (!electron && !worker) return
    const handler = node.arguments.find(isFunctionLike)
    if (!handler) return
    if (!readsIpcPayload(file, handler)) return
    const validation = validationsIn(file, handler)[0]
    sites.push(
      siteFor(file, path, node, {
        kind: "ipc",
        framework: electron ? "electron-ipc" : "node-worker-ipc",
        symbol: `${receiver}.${method} ${stringArgument(node) ?? "channel"}`,
        what: "IPC payload",
        validated: Boolean(validation),
        ...(validation ? { schema: validation.schema, validation } : {}),
        ...(!validation ? { reason: "IPC payload is used without a schema parse" } : {}),
      }),
    )
  })
  return sites
}

function toolSites(
  file: ts.SourceFile,
  path: string,
  declared: ReadonlyMap<string, BoundarySchema>,
): BoundarySite[] {
  const sites: BoundarySite[] = []
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return
    const name = calleeName(node.expression)
    if (name !== "Tool.define" && name !== "defineTool") return
    const parameters = propertyNamed(node, "parameters")
    const symbol = stringArgument(node) ?? "tool"
    if (!parameters) {
      sites.push(
        siteFor(file, path, node, {
          kind: "tool",
          framework: "nocowboy-tool",
          symbol,
          what: "tool arguments",
          validated: false,
          reason: "tool definition has no parameters schema",
        }),
      )
      return
    }
    const schema = schemaExpressionName(parameters.initializer)
    const permissive = isPermissiveExpression(parameters.initializer, declared)
    const known = isSchemaExpression(parameters.initializer, declared)
    const validation: BoundaryValidation = {
      schema: schema ?? "parameters",
      line: lineOf(file, parameters.initializer),
      detail: snippet(parameters.initializer),
    }
    sites.push(
      siteFor(file, path, parameters, {
        kind: "tool",
        framework: "nocowboy-tool",
        symbol,
        what: "tool arguments",
        validated: known && !permissive,
        ...(known && !permissive ? { schema: schema ?? "parameters", validation } : {}),
        ...(permissive
          ? { reason: "parameters schema accepts arbitrary input" }
          : !known
            ? { reason: "parameters expression is not a recognised schema" }
            : {}),
      }),
    )
  })
  return sites
}

function mcpSites(
  file: ts.SourceFile,
  path: string,
  declared: ReadonlyMap<string, BoundarySchema>,
): BoundarySite[] {
  const sites: BoundarySite[] = []
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return
    const callee = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return
    const receiver = receiverName(callee.expression) ?? ""
    const method = callee.name.text
    if (method === "setRequestHandler" && /server$/i.test(receiver)) {
      const requestType = stringArgument(node)
      if (!requestType?.includes("CallToolRequestSchema")) return
      const handler = node.arguments.find(isFunctionLike)
      if (!handler) return
      const validation = validationsIn(file, handler)[0]
      sites.push(
        siteFor(file, path, node, {
          kind: "mcp",
          framework: "mcp-sdk",
          symbol: "CallToolRequestSchema",
          what: "MCP tool-call arguments",
          validated: Boolean(validation),
          ...(validation ? { schema: validation.schema, validation } : {}),
          ...(!validation ? { reason: "request.params.arguments are used without a schema parse" } : {}),
        }),
      )
      return
    }
    if (method !== "tool" && method !== "registerTool") return
    if (!/server$/i.test(receiver)) return
    const symbol = stringArgument(node) ?? "tool"
    if (method === "tool") {
      const schemaArg = node.arguments.slice(1).find((argument) => isSchemaExpression(argument, declared))
      const permissiveArg = node.arguments.slice(1).find((argument) => isPermissiveExpression(argument, declared))
      const schemaName = schemaArg ? schemaExpressionName(schemaArg) : undefined
      sites.push(
        siteFor(file, path, node, {
          kind: "mcp",
          framework: "mcp-sdk",
          symbol,
          what: "MCP tool arguments",
          validated: Boolean(schemaArg) && !permissiveArg,
          ...(schemaArg && !permissiveArg ? { schema: schemaName ?? "schema" } : {}),
          ...(!schemaArg ? { reason: "server.tool has no schema argument" } : permissiveArg ? { reason: "tool schema accepts arbitrary input" } : {}),
        }),
      )
      return
    }
    const options = unwrap(node.arguments[1] ?? ts.factory.createObjectLiteralExpression())
    const schemaProperty = ts.isObjectLiteralExpression(options)
      ? options.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) &&
            ts.isIdentifier(property.name) &&
            ["inputSchema", "args", "parameters"].includes(property.name.text),
        )
      : undefined
    const validated = schemaProperty ? !isPermissiveExpression(schemaProperty.initializer, declared) : false
    sites.push(
      siteFor(file, path, node, {
        kind: "mcp",
        framework: "mcp-sdk",
        symbol,
        what: "MCP tool arguments",
        validated,
        ...(schemaProperty && validated ? { schema: schemaExpressionName(schemaProperty.initializer) ?? "inputSchema" } : {}),
        ...(!schemaProperty
          ? { reason: "registerTool has no input schema" }
          : !validated
            ? { reason: "input schema accepts arbitrary input" }
            : {}),
      }),
    )
  })
  return sites
}

function sourceKind(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX
  if (/\.(js|mjs|cjs)$/.test(path)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

export function analyzeTypescript(file: BoundaryFile): BoundaryAnalysis {
  const source = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, sourceKind(file.path))
  const declared = collectSchemas(source)
  const sites = [
    ...effectHttpSites(source, file.path, declared),
    ...expressHttpSites(source, file.path),
    ...nodeHttpSites(source, file.path),
    ...ipcSites(source, file.path),
    ...toolSites(source, file.path, declared),
    ...mcpSites(source, file.path, declared),
  ]
  const validations = [...declared.values()].map((schema) => ({
    schema: schema.name,
    line: schema.line,
    detail: `${schema.framework} schema ${schema.name}`,
  }))
  return { sites, schemas: [...declared.values()], validations, unsupported: [] }
}
