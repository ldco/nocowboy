/**
 * REST route adapter.
 *
 * Finds route registrations in TypeScript/JavaScript, Python and Go and asks
 * two questions a source text can answer:
 *
 *   - the application uses an auth middleware convention, but this route's
 *     handler chain does not (missing auth on a route);
 *   - an error response is sent with a 2xx status (the client treats a failure
 *     as success).
 *
 * A repository with no auth middleware convention is not guessed at: the
 * adapter reports the auth check as unchecked instead of flagging every route.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { EXPRESS_RECEIVERS, HTTP_METHODS } from "../../languages/boundary/catalog"
import { balancedRegion, extensionOf, lineAt, normalizePath, type SourceFile } from "../domain/source"

export const REST_RULE_IDS = {
  routeWithoutAuth: "api/route-without-auth",
  errorStatus: "api/rest-error-status",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const AUTH_MARKERS: readonly RegExp[] = [
  /\b(?:auth|authenticate|authorize|authentication|authorization)\b/i,
  /\brequire(?:Auth|User|Role|Permission|Admin)\b/,
  /\bwith(?:Auth|User|Role|Permission)\b/,
  /\bisAuthenticated\b/,
  /\bensureLoggedIn\b/,
  /\bverifyToken\b/,
  /\bprotectedRoute\b/,
  /\bcheckAuth\b/,
  /\bDepends\(\s*(?:get_current_user|current_user|require_auth)\b/,
]

const GLOBAL_AUTH: readonly RegExp[] = [
  /\.use\(\s*[^)]*(?:auth|authenticate|requireAuth|ensureLoggedIn|verifyToken)/i,
  /add_middleware\(\s*(?:Auth|Authentication|JWT)/,
]

interface RouteSite {
  path: string
  route: string
  method: string
  line: number
  framework: string
  language: string
  /** The handler chain contains an auth middleware. */
  auth: boolean
  /** The route registration text, for evidence. */
  snippet: string
}

const TS_RECEIVER = [...EXPRESS_RECEIVERS].join("|")
const TS_METHOD = [...HTTP_METHODS].join("|")
const TS_ROUTE = new RegExp(`\\b(${TS_RECEIVER})\\s*\\.\\s*(${TS_METHOD})\\s*\\(`, "g")
const PY_ROUTE = /\b([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)?)\s*\.\s*(get|post|put|patch|delete|route)\s*\(/g
const GO_ROUTE = /\b(?:([A-Za-z_][\w]*)\.)?(GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)\s*\(\s*"([^"]*)"/g

function hasAuth(text: string): boolean {
  return AUTH_MARKERS.some((marker) => marker.test(text))
}

function routeText(source: string, openIndex: number): string {
  const region = balancedRegion(source, openIndex, { open: "(", close: ")" })
  return region ?? source.slice(openIndex, openIndex + 200)
}

function firstString(region: string): string {
  return region.match(/^\s*\(\s*(["'])([^"']*)\1/)?.[2] ?? ""
}

/** Every route registration in one file. */
function scanRoutes(file: SourceFile): RouteSite[] {
  const extension = extensionOf(file.path)
  const sites: RouteSite[] = []
  if (["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extension)) {
    for (const match of file.source.matchAll(TS_ROUTE)) {
      const receiver = match[1] ?? ""
      const method = (match[2] ?? "").toLowerCase()
      const open = (match.index ?? 0) + match[0].length - 1
      const region = routeText(file.source, open)
      const path = firstString(region)
      if (!path) continue
      sites.push({
        path: file.path,
        route: path,
        method: method === "route" ? "all" : method,
        line: lineAt(file.source, match.index ?? 0),
        framework: receiver,
        language: "typescript",
        auth: hasAuth(region),
        snippet: `${receiver}.${method}(${path}…)`,
      })
    }
    return sites
  }
  if (extension === "py") {
    for (const match of file.source.matchAll(PY_ROUTE)) {
      const receiver = match[1] ?? ""
      if (!/(app|router|api|blueprint|bp)$/i.test(receiver)) continue
      const open = (match.index ?? 0) + match[0].length - 1
      const region = routeText(file.source, open)
      const route = firstString(region)
      if (!route) continue
      sites.push({
        path: file.path,
        route,
        method: (match[2] ?? "").toLowerCase(),
        line: lineAt(file.source, match.index ?? 0),
        framework: receiver,
        language: "python",
        auth: hasAuth(region) || hasAuth(file.source.slice(match.index ?? 0, (match.index ?? 0) + 400)),
        snippet: `@${receiver}.${match[2]}(${route}…)`,
      })
    }
    return sites
  }
  if (extension === "go") {
    for (const match of file.source.matchAll(GO_ROUTE)) {
      const receiver = match[1] ?? ""
      const method = (match[2] ?? "").toLowerCase()
      if (method === "handle" || method === "handlefunc") {
        const route = match[3] ?? ""
        if (!route.startsWith("/")) continue
        sites.push({
          path: file.path,
          route,
          method: "all",
          line: lineAt(file.source, match.index ?? 0),
          framework: receiver || "http",
          language: "go",
          auth: hasAuth(file.source.slice(match.index ?? 0, (match.index ?? 0) + 300)),
          snippet: `${receiver ? `${receiver}.` : ""}${match[2]}("${route}")`,
        })
        continue
      }
      const route = match[3] ?? ""
      sites.push({
        path: file.path,
        route,
        method,
        line: lineAt(file.source, match.index ?? 0),
        framework: receiver || "router",
        language: "go",
        auth: hasAuth(file.source.slice(match.index ?? 0, (match.index ?? 0) + 300)),
        snippet: `${receiver ? `${receiver}.` : ""}${match[2]}("${route}")`,
      })
    }
  }
  return sites
}

interface RestScan {
  sites: RouteSite[]
  findings: AuditFinding[]
  /** True when any scanned file uses an auth middleware convention. */
  authConvention: boolean
}

export function scanRest(files: readonly SourceFile[]): RestScan {
  const sites: RouteSite[] = []
  let authConvention = false
  let errorStatus = false
  for (const file of files) {
    const extension = extensionOf(file.path)
    if (!["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "py", "go"].includes(extension)) continue
    sites.push(...scanRoutes(file))
    if (AUTH_MARKERS.some((marker) => marker.test(file.source))) authConvention = true
    if (GLOBAL_AUTH.some((marker) => marker.test(file.source))) authConvention = true
    if (/\.status\(\s*2\d\d\s*\)[\s\S]{0,80}(?:error|err|message\s*:\s*["'](?:error|failed))/i.test(file.source)) {
      errorStatus = true
    }
  }

  const findings: AuditFinding[] = []
  const authRoutes = sites.filter((site) => site.auth).length
  if (authConvention && authRoutes > 0) {
    for (const site of sites) {
      if (site.auth) continue
      findings.push(
        createFinding({
          language: "any",
          ruleId: REST_RULE_IDS.routeWithoutAuth,
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: site.path,
          line: site.line,
          evidence: [
            `${site.method.toUpperCase()} ${site.route} (${site.framework})`,
            `${authRoutes} other route(s) in the scan carry an auth middleware`,
          ],
          repro: REPRO,
          message: `route ${site.method.toUpperCase()} ${site.route} has no auth middleware`,
          symbol: `route:${site.method}:${normalizePath(site.route)}`,
        }),
      )
    }
  }
  if (errorStatus) {
    for (const file of files) {
      if (!/\.status\(\s*2\d\d\s*\)[\s\S]{0,80}(?:error|err|message\s*:\s*["'](?:error|failed))/i.test(file.source)) continue
      findings.push(
        createFinding({
          language: "any",
          ruleId: REST_RULE_IDS.errorStatus,
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file.path,
          line: lineAt(file.source, Math.max(0, file.source.search(/\.status\(\s*2\d\d\s*\)/))),
          evidence: [`${file.path} returns a 2xx status with an error body`],
          repro: REPRO,
          message: "error response is sent with a 2xx status",
          symbol: `rest-error-status:${normalizePath(file.path)}`,
        }),
      )
    }
  }
  return { sites, findings, authConvention }
}
