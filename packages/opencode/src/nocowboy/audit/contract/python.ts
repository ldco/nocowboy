/**
 * Python route adapter.
 *
 * A FastAPI route that accepts a request body without a declared schema is a
 * contract hole: the handler reads unvalidated JSON. The adapter is syntactic
 * on purpose — it proves the handler signature has no body model, which is
 * enough for a deterministic finding without importing or executing Python.
 */

import type { ContractTree } from "./files"
import { extensionOf } from "./files"
import { balancedRegion, lineAt, splitTopLevel } from "./text"

interface PythonRouteFact {
  handler: string
  method: string
  route: string
  path: string
  line: number
  /** The handler declares a body schema parameter. */
  hasSchema: boolean
}

const ROUTE = /@\s*[A-Za-z_$][\w$.]*\.(get|post|put|patch|delete|route)\s*\(/g

const BODY_METHODS: ReadonlySet<string> = new Set(["post", "put", "patch"])

const PRIMITIVE =
  /^(?:str|int|float|bool|bytes|bytearray|None|Any|object|datetime|date|time|timedelta|UUID|Decimal|dict|list|tuple|set|frozenset)\b/

const NON_BODY =
  /^(?:Query|Path|Header|Cookie|Depends|Security|Request|Response|BackgroundTasks|WebSocket|TestClient)\b/

function methodSet(decorator: string, region: string): string[] {
  if (decorator !== "route") return [decorator]
  const methods = region.match(/\bmethods\s*=\s*\[([^\]]*)\]/)?.[1]
  if (!methods) return []
  return [...methods.matchAll(/["']([A-Za-z]+)["']/g)].map((match) => (match[1] ?? "").toLowerCase())
}

function annotationHasSchema(annotation: string | undefined): boolean {
  if (!annotation) return false
  const cleaned = annotation.trim()
  if (!cleaned) return false
  if (PRIMITIVE.test(cleaned) && !cleaned.includes("[")) return false
  if (NON_BODY.test(cleaned)) return false
  return true
}

function signatureHasSchema(params: string): boolean {
  for (const raw of splitTopLevel(params)) {
    const param = raw.replace(/^[*]+/, "").trim()
    if (!param || param === "/") continue
    const colon = param.indexOf(":")
    if (colon === -1) continue
    const annotation = param.slice(colon + 1).split("=")[0]
    if (annotationHasSchema(annotation)) return true
  }
  return false
}

/** Every decorated route handler in the tree, with its schema verdict. */
export function analyzePythonRoutes(tree: ContractTree): PythonRouteFact[] {
  const routes: PythonRouteFact[] = []
  for (const file of tree.files) {
    if (extensionOf(file.path) !== "py") continue
    for (const match of file.source.matchAll(ROUTE)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      const after = file.source.slice(open + region.length)
      // Additional decorators may sit between the route decorator and the def.
      const def = after.match(/^(?:\s*@[^\n]*(?:\n|$))*\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/)
      if (!def?.[1]) continue
      const defIndex = open + region.length + (def.index ?? 0)
      const paramsOpen = file.source.indexOf("(", defIndex)
      const params = balancedRegion(file.source, paramsOpen, { open: "(", close: ")" })
      if (!params) continue
      const route = region.match(/^\s*\(\s*(["'])([^"']*)\1/)?.[2] ?? ""
      for (const method of methodSet((match[1] ?? "").toLowerCase(), region)) {
        routes.push({
          handler: def[1],
          method,
          route,
          path: file.path,
          line: lineAt(file.source, match.index ?? 0),
          hasSchema: signatureHasSchema(params.slice(1, -1)),
        })
      }
    }
  }
  return routes
}

/** True when the route accepts a body that must be schema-validated. */
export function routeRequiresSchema(method: string): boolean {
  return BODY_METHODS.has(method)
}
