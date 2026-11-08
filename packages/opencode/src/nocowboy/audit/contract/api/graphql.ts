/**
 * GraphQL adapter.
 *
 * Reads SDL structurally: types, fields, arguments, return types and
 * directives. It cannot prove runtime behaviour, so it enforces the contract
 * conventions an SDL can show:
 *
 *   - once the schema uses an auth directive, every non-scalar operation field
 *     must carry one (auth per field);
 *   - a list field exposed on `Query` must accept a pagination argument;
 *   - a server config must set a query-depth limit and must not hard-enable
 *     introspection;
 *   - a resolver loop that calls the data layer once per parent is N+1.
 *
 * A schema with no server config leaves the depth/introspection checks
 * unchecked, never clean.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { balancedRegion, extensionOf, lineAt, normalizePath, type SourceFile } from "../domain/source"

export const GRAPHQL_RULE_IDS = {
  fieldWithoutAuth: "api/graphql-field-without-auth",
  noDepthLimit: "api/graphql-no-depth-limit",
  introspection: "api/graphql-introspection-enabled",
  missingPagination: "api/graphql-missing-pagination",
  nPlusOne: "db/n-plus-one",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const AUTH_DIRECTIVES: ReadonlySet<string> = new Set([
  "auth",
  "authorized",
  "authenticated",
  "requiresauth",
  "hasrole",
  "haspermission",
  "protected",
  "isauthenticated",
])

const PAGINATION_ARGS: ReadonlySet<string> = new Set([
  "first",
  "last",
  "limit",
  "offset",
  "after",
  "before",
  "page",
  "per_page",
  "skip",
  "take",
])

const SCALARS: ReadonlySet<string> = new Set([
  "ID",
  "String",
  "Int",
  "Float",
  "Boolean",
  "DateTime",
  "Date",
  "Time",
  "JSON",
  "UUID",
  "Decimal",
  "BigInt",
  "Long",
  "Upload",
])

interface GraphqlField {
  name: string
  args: string[]
  directives: string[]
  /** Named return type with list wrappers removed. */
  returns: string
  isList: boolean
  line: number
}

interface GraphqlType {
  name: string
  kind: "type" | "input" | "interface" | "enum" | "scalar" | "union"
  fields: GraphqlField[]
  directives: string[]
}

interface GraphqlSchema {
  path: string
  source: string
  types: Map<string, GraphqlType>
}

const TYPE_HEADER = /^\s*(extend\s+)?(type|input|interface|enum|scalar|union)\s+([_A-Za-z][_0-9A-Za-z]*)\s*([^{]*)\{?/gm

function directiveNames(text: string): string[] {
  const names: string[] = []
  const pattern = /@([_A-Za-z][_0-9A-Za-z]*)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) names.push((match[1] ?? "").toLowerCase())
  return names
}

function fieldArguments(raw: string): string[] {
  const names: string[] = []
  for (const part of raw.split(",")) {
    const name = part.trim().match(/^([_A-Za-z][_0-9A-Za-z]*)\s*:/)
    if (name?.[1]) names.push(name[1])
  }
  return names
}

function returnType(raw: string): { returns: string; isList: boolean } {
  const cleaned = raw.trim()
  const isList = cleaned.includes("[")
  const named = cleaned.replace(/[[\]!]/g, "").trim()
  return { returns: named, isList }
}

/** Parse one SDL document. Unknown constructs are skipped, not guessed. */
export function parseGraphql(path: string, source: string): GraphqlSchema {
  const types = new Map<string, GraphqlType>()
  const clean = source.replace(/"""[\s\S]*?"""/g, (value) => value.replace(/[^\n]/g, " "))
  for (const match of clean.matchAll(TYPE_HEADER)) {
    const kind = match[2] as GraphqlType["kind"]
    const name = match[3] ?? ""
    if (!name) continue
    const headerLine = lineAt(clean, match.index ?? 0)
    if (kind === "scalar" || kind === "union") {
      types.set(name, { name, kind, fields: [], directives: directiveNames(match[4] ?? "") })
      continue
    }
    const open = clean.indexOf("{", (match.index ?? 0) + match[0].length - 1)
    if (open === -1) continue
    const block = balancedRegion(clean, open, { open: "{", close: "}" })
    if (!block) continue
    const fields: GraphqlField[] = []
    const body = block.slice(1, -1)
    let offset = open + 1
    for (const rawLine of body.split("\n")) {
      const lineText = rawLine.split("#")[0] ?? ""
      const lineStart = offset
      offset += rawLine.length + 1
      if (kind === "enum") {
        const enumValue = lineText.trim()
        if (enumValue) {
          fields.push({ name: enumValue, args: [], directives: directiveNames(lineText), returns: "", isList: false, line: lineAt(clean, lineStart) })
        }
        continue
      }
      const field = lineText.match(/^\s*([_A-Za-z][_0-9A-Za-z]*)\s*(\(([\s\S]*?)\))?\s*:\s*([^\s@#]+)\s*(.*)$/)
      if (!field) continue
      const fieldName = field[1] ?? ""
      if (fieldName.startsWith("__")) continue
      const { returns, isList } = returnType(field[4] ?? "")
      fields.push({
        name: fieldName,
        args: fieldArguments(field[3] ?? ""),
        directives: directiveNames(field[5] ?? ""),
        returns,
        isList,
        line: lineAt(clean, lineStart),
      })
    }
    const existing = types.get(name)
    if (existing) existing.fields.push(...fields)
    else types.set(name, { name, kind, fields, directives: directiveNames(match[4] ?? "") })
  }
  return { path, source, types }
}

const SERVER_MARKERS = /\bnew\s+ApolloServer\b|createYoga\s*\(|graphqlHTTP\s*\(|\bnew\s+GraphQLServer\b|from\s+["']express-graphql["']|from\s+["']@apollo\/server["']|from\s+["']graphql-yoga["']/
const DEPTH_MARKERS = /depthLimit|maxDepth|max_depth|queryDepth|depth-limit|depth_limit|validationRules[\s\S]{0,120}depth/
const INTROSPECTION_ON = /introspection\s*:\s*true/

interface GraphqlScan {
  schemas: GraphqlSchema[]
  findings: AuditFinding[]
  /** True when code configures a GraphQL server. */
  serverConfigured: boolean
  /** True when the server config proves a depth limit. */
  depthLimitConfigured: boolean
  /** Code files that configure a GraphQL server. */
  serverFiles: string[]
}

function finding(ruleId: string, path: string, line: number, message: string, evidence: string[], symbol: string): AuditFinding {
  return createFinding({
    language: "any",
    ruleId,
    ruleVersion: RULE_VERSION,
    severity: "warning",
    confidence: "hypothesis",
    detector: "deterministic",
    path,
    line,
    evidence,
    repro: REPRO,
    message,
    symbol,
  })
}

/** SDL files only; a `.ts` file with SDL is a code file, not a schema file. */
function isGraphqlSchemaPath(path: string): boolean {
  return ["graphql", "gql"].includes(extensionOf(path))
}

export function scanGraphql(files: readonly SourceFile[]): GraphqlScan {
  const schemas: GraphqlSchema[] = []
  for (const file of files) {
    if (!isGraphqlSchemaPath(file.path)) continue
    schemas.push(parseGraphql(file.path, file.source))
  }
  const codeFiles = files.filter((file) => ["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rb", "cs"].includes(extensionOf(file.path)))
  const serverFiles = codeFiles.filter((file) => SERVER_MARKERS.test(file.source))
  const serverConfigured = serverFiles.length > 0
  const depthLimitConfigured = serverFiles.some((file) => DEPTH_MARKERS.test(file.source))
  const findings: AuditFinding[] = []

  for (const schema of schemas) {
    const operations = [schema.types.get("Query"), schema.types.get("Mutation"), schema.types.get("Subscription")].filter(
      (entry): entry is GraphqlType => entry !== undefined,
    )
    const usesAuth = operations.some((type) => type.fields.some((field) => field.directives.some((name) => AUTH_DIRECTIVES.has(name))))
    if (usesAuth) {
      for (const type of operations) {
        for (const field of type.fields) {
          if (field.directives.some((name) => AUTH_DIRECTIVES.has(name))) continue
          // Scalar-only fields (health, version) are public by convention.
          if (SCALARS.has(field.returns)) continue
          findings.push(
            finding(
              GRAPHQL_RULE_IDS.fieldWithoutAuth,
              schema.path,
              field.line,
              `field ${type.name}.${field.name} has no auth directive while the schema uses auth`,
              [
                `${type.name}.${field.name}: ${field.returns}`,
                "other fields declare @auth/@authorized/@authenticated",
              ],
              `${type.name}.${field.name}`,
            ),
          )
        }
      }
    }
    const query = schema.types.get("Query")
    if (query) {
      for (const field of query.fields) {
        if (!field.isList) continue
        const paginated = field.args.some((arg) => PAGINATION_ARGS.has(arg.toLowerCase()))
        if (paginated) continue
        findings.push(
          finding(
            GRAPHQL_RULE_IDS.missingPagination,
            schema.path,
            field.line,
            `list field Query.${field.name} accepts no pagination argument`,
            [`Query.${field.name}: [${field.returns}]`, `args: ${field.args.join(", ") || "none"}`],
            `Query.${field.name}`,
          ),
        )
      }
    }
  }

  if (serverConfigured) {
    for (const file of serverFiles) {
      if (!depthLimitConfigured) {
        findings.push(
          finding(
            GRAPHQL_RULE_IDS.noDepthLimit,
            file.path,
            lineAt(file.source, Math.max(0, file.source.search(SERVER_MARKERS))),
            "GraphQL server has no query-depth limit",
            [`server config: ${file.path}`, "no depthLimit/maxDepth/validationRules depth guard"],
            `graphql-server:${normalizePath(file.path)}`,
          ),
        )
      }
      if (INTROSPECTION_ON.test(file.source)) {
        findings.push(
          finding(
            GRAPHQL_RULE_IDS.introspection,
            file.path,
            lineAt(file.source, Math.max(0, file.source.search(INTROSPECTION_ON))),
            "GraphQL introspection is enabled",
            [`server config: ${file.path}`, "introspection: true"],
            `graphql-introspection:${normalizePath(file.path)}`,
          ),
        )
      }
    }
  }

  return { schemas, findings, serverConfigured, depthLimitConfigured, serverFiles: serverFiles.map((file) => file.path) }
}
