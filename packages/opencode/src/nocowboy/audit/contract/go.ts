/**
 * Go route/handler adapter.
 *
 * A handler is any function that accepts `http.ResponseWriter`. It is
 * registered when its identifier appears as an argument of a routing call
 * (`HandleFunc`, `mux.Handle`, `router.GET`, …). A handler that no routing
 * call names is dead routing surface: the endpoint exists in code and cannot
 * be reached — the exact drift this rule exists to report.
 */

import type { ContractTree } from "./files"
import { extensionOf } from "./files"
import { balancedRegion, lineAt } from "./text"

interface GoHandlerFact {
  name: string
  path: string
  line: number
  registered: boolean
}

const HANDLER = /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/g
const ROUTING =
  /\b[A-Za-z_]\w*\s*\.\s*(HandleFunc|Handle|HandlerFunc|GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|GETHandler|Get|Post|Put|Patch|Delete|Any|Route)\s*\(/g

function identifiers(text: string): string[] {
  return [...text.matchAll(/\b[A-Za-z_]\w*\b/g)].map((match) => match[0])
}

function routeRegistrations(tree: ContractTree): Set<string> {
  const registered = new Set<string>()
  for (const file of tree.files) {
    if (extensionOf(file.path) !== "go") continue
    for (const match of file.source.matchAll(ROUTING)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      for (const identifier of identifiers(region.slice(1, -1))) registered.add(identifier)
    }
  }
  return registered
}

/** Every `http.ResponseWriter` handler and whether a routing call registers it. */
export function analyzeGoHandlers(tree: ContractTree): GoHandlerFact[] {
  const registered = routeRegistrations(tree)
  const handlers: GoHandlerFact[] = []
  for (const file of tree.files) {
    if (extensionOf(file.path) !== "go" || file.path.endsWith("_test.go")) continue
    for (const match of file.source.matchAll(HANDLER)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const params = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!params || !params.includes("http.ResponseWriter")) continue
      const name = match[1] ?? ""
      handlers.push({
        name,
        path: file.path,
        line: lineAt(file.source, match.index ?? 0),
        registered: registered.has(name),
      })
    }
  }
  return handlers
}
