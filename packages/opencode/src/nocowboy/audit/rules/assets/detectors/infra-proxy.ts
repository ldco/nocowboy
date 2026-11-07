/** Reverse-proxy detectors: nginx, Traefik, Caddy, Envoy, HAProxy. */

import type { AuditFinding } from "../../../finding"
import { emit, type ScanContext } from "./shared"

const TLS = /\b(?:ssl|tls|https|443|websecure|transport_socket|certificate)\b/i
const HEADERS = /\b(?:add_header|headers|response_headers_to_add|http-response\s+set-header|header)\b/i
const RATE_LIMIT = /(?:limit_req|ratelimit|rate-limit|rate_limits?|rate\s*\(\s*\d+|rateLimits?)/i
const ADMIN = /api\.insecure\s*:\s*true|\binsecure\s*:\s*true|stats\s+enable\b|stub_status\b|admin\s+(?::|\d+\.\d+\.\d+\.\d+)|address\s*:\s*0\.0\.0\.0/i

export function scanProxy(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  if (!TLS.test(context.source)) findings.push(emit(context, "asset/infra-proxy-no-tls", 0, "proxy config has no TLS listener", ["no ssl/tls/443/websecure directive"], "tls"))
  if (!HEADERS.test(context.source)) {
    findings.push(emit(context, "asset/infra-proxy-missing-headers", 0, "proxy config sets no security headers", ["no header directive"], "headers"))
  }
  if (!RATE_LIMIT.test(context.source)) {
    findings.push(emit(context, "asset/infra-proxy-no-rate-limit", 0, "proxy config has no rate limit", ["no rate-limit directive"], "rate-limit"))
  }
  const admin = ADMIN.exec(context.source)
  if (admin) {
    findings.push(emit(context, "asset/infra-proxy-exposed-admin", admin.index, "proxy admin/metrics surface is exposed", [admin[0].trim()], "admin"))
  }
  return findings
}
