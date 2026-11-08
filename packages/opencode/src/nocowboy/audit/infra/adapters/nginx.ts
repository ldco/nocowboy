/**
 * nginx adapter.
 *
 * Reads `server`, `upstream` and `location` blocks and checks the edge defects
 * a config read can prove: a TLS listener without a certificate, a plain-HTTP
 * listener without a redirect, deprecated TLS versions, an unauthenticated
 * status/admin location, missing security headers, a single-backend upstream
 * (SPOF), and an external upstream reached over plain HTTP.
 */

import type { AuditFinding } from "../../finding"
import { INFRA_RULE_IDS } from "../rules"
import { configBlock, infraFinding, maskHashComments, allLineMatches } from "../checks"
import type { InfraAdapter, InfraFile } from "../types"
import { isNginxFile } from "../detect"

const ADMIN_LOCATION = /\/(?:admin|status|nginx_status|actuator|metrics)\b/
const EXTERNAL_HOST = /^(?!localhost$|127\.0\.0\.1$|\[::1\]$)[^/]*\.[^/]*$/

function servers(source: string): Array<{ index: number; block: string }> {
  const out: Array<{ index: number; block: string }> = []
  for (const match of source.matchAll(/\bserver\s*\{/g)) {
    const brace = source.indexOf("{", match.index ?? 0)
    const block = configBlock(source, brace)
    if (!block) continue
    out.push({ index: match.index ?? 0, block })
  }
  return out
}

function upstreamNames(source: string): Set<string> {
  const names = new Set<string>()
  for (const match of source.matchAll(/\bupstream\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)) names.add(match[1] ?? "")
  return names
}

function listenPorts(block: string): number[] {
  const ports: number[] = []
  for (const match of block.matchAll(/^\s*listen\s+([^;]+);/gm)) {
    const value = (match[1] ?? "").trim()
    if (value.includes("unix:")) continue
    const port = value.match(/^(?:\[[^\]]+\]:)?(\d+)/)?.[1]
    if (port) ports.push(Number(port))
  }
  return ports
}

function locationFindings(filePath: string, source: string, fileIndex: number, block: string, findings: AuditFinding[]): void {
  for (const match of block.matchAll(/\blocation\s+([^\s{]+)\s*\{/g)) {
    const location = match[1] ?? ""
    if (!ADMIN_LOCATION.test(location)) continue
    const brace = block.indexOf("{", match.index ?? 0)
    const body = configBlock(block, brace) ?? ""
    if (/\b(?:allow|deny|auth_basic|auth_request)\b/.test(body)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.nginx.exposedAdmin,
        path: filePath,
        line: fileIndex + (match.index ?? 0),
        message: `admin endpoint ${location} is reachable without an allow/deny or auth rule`,
        evidence: [`location ${location}`, "restrict the endpoint with allow/deny or auth_basic"],
        symbol: `admin:${location}`,
        severity: "error",
      }),
    )
  }
}

export const NGINX_ADAPTER: InfraAdapter = {
  id: "nginx",
  title: "nginx",
  category: "edge",
  tools: ["nginx"],
  matches: isNginxFile,
  analyze: analyzeNginxFiles,
  conformance: {
    defect: [
      {
        path: "nginx.conf",
        source: [
          "http {",
          "  upstream api {",
          "    server 10.0.0.1:8080;",
          "  }",
          "  server {",
          "    listen 80;",
          "    location / { proxy_pass http://api.example.com; }",
          "  }",
          "  server {",
          "    listen 443 ssl;",
          "    ssl_certificate /etc/ssl/certs/site.pem;",
          "    ssl_certificate_key /etc/ssl/private/site.key;",
          "    ssl_protocols TLSv1 TLSv1.1;",
          "    location /nginx_status { stub_status on; }",
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "nginx.conf",
        source: [
          "http {",
          "  limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;",
          "  upstream app_upstream {",
          "    server 10.0.0.1:8080;",
          "    server 10.0.0.2:8080;",
          "  }",
          "  server {",
          "    listen 80;",
          "    return 301 https://$host$request_uri;",
          "  }",
          "  server {",
          "    listen 443 ssl;",
          "    ssl_certificate /etc/ssl/certs/site.pem;",
          "    ssl_certificate_key /etc/ssl/private/site.key;",
          "    ssl_protocols TLSv1.2 TLSv1.3;",
          '    add_header Strict-Transport-Security "max-age=31536000" always;',
          "    add_header X-Content-Type-Options nosniff always;",
          "    client_max_body_size 1m;",
          "    location /nginx_status {",
          "      allow 127.0.0.1;",
          "      deny all;",
          "    }",
          "    location / {",
          "      limit_req zone=api burst=20 nodelay;",
          "      proxy_read_timeout 30s;",
          "      proxy_pass http://app_upstream;",
          "    }",
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
  },
}

function serverLine(source: string, index: number): number {
  return source.slice(0, Math.max(0, index)).split("\n").length
}

function analyzeNginxFiles(files: readonly InfraFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files.filter(isNginxFile)) {
    const masked = maskHashComments(file.source)
    const upstreams = upstreamNames(masked)
    const serverBlocks = servers(masked)
    const hasCert = /^\s*ssl_certificate\s+/m.test(masked)
    const hasHeaders =
      /add_header\s+Strict-Transport-Security\b/i.test(masked) &&
      /add_header\s+X-Content-Type-Options\b/i.test(masked)

    for (const server of serverBlocks) {
      const ports = listenPorts(server.block)
      const redirects = /return\s+301\s+https:\/\//.test(server.block)
      const cert = /^\s*ssl_certificate\s+/m.test(server.block)
      const tlsPort = ports.includes(443) || cert
      const plainPort = ports.includes(80) || (ports.length === 0 && !cert)
      if (tlsPort && !cert) {
        findings.push(
          infraFinding({
            ruleId: INFRA_RULE_IDS.nginx.missingTls,
            path: file.path,
            line: serverLine(file.source, server.index),
            message: "a TLS listener has no ssl_certificate",
            evidence: ["listen 443 without ssl_certificate", "terminate TLS with a certificate or remove the listener"],
            symbol: `tls:${file.path}:${server.index}`,
            severity: "error",
          }),
        )
      }
      if (plainPort && !redirects) {
        findings.push(
          infraFinding({
            ruleId: INFRA_RULE_IDS.nginx.missingTlsRedirect,
            path: file.path,
            line: serverLine(file.source, server.index),
            message: "a plain-HTTP server does not redirect to HTTPS",
            evidence: ["listen 80 without a 301 redirect to https", "redirect every plain request to the TLS listener"],
            symbol: `redirect:${file.path}:${server.index}`,
          }),
        )
      }
      const protocols = server.block.match(/^\s*ssl_protocols\s+([^;]+);/m)?.[1] ?? ""
      if (/\b(?:TLSv1(?:\.1)?|SSLv3)(?![.\d])/.test(protocols)) {
        findings.push(
          infraFinding({
            ruleId: INFRA_RULE_IDS.nginx.deprecatedTls,
            path: file.path,
            line: serverLine(file.source, server.index),
            message: "ssl_protocols enables a deprecated TLS version",
            evidence: [`ssl_protocols ${protocols.trim()}`, "allow only TLSv1.2 and TLSv1.3"],
            symbol: `tls-version:${protocols.trim()}`,
            severity: "error",
          }),
        )
      }
      locationFindings(file.path, file.source, server.index === 0 ? 1 : file.source.slice(0, server.index).split("\n").length, server.block, findings)
    }

    for (const match of masked.matchAll(/\bupstream\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)) {
      const brace = masked.indexOf("{", match.index ?? 0)
      const block = configBlock(masked, brace) ?? ""
      const backends = [...block.matchAll(/^\s*server\s+[^;]+;/gm)].length
      if (backends !== 1) continue
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.nginx.upstreamSingle,
          path: file.path,
          line: serverLine(file.source, match.index ?? 0),
          message: `upstream ${match[1]} has a single backend (SPOF)`,
          evidence: [`upstream ${match[1]} declares one server`, "add a second backend or a retry/failover policy"],
          symbol: `upstream:${match[1]}`,
        }),
      )
    }

    for (const match of masked.matchAll(/\bproxy_pass\s+http:\/\/([^\s;]+)/g)) {
      const host = (match[1] ?? "").split("/")[0] ?? ""
      if (upstreams.has(host) || !EXTERNAL_HOST.test(host)) continue
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.nginx.proxyPassInsecure,
          path: file.path,
          line: serverLine(file.source, match.index ?? 0),
          message: `external upstream ${host} is reached over plain HTTP`,
          evidence: [`proxy_pass http://${host}`, "use https:// for an external upstream"],
          symbol: `proxy-pass:${host}`,
        }),
      )
    }

    if ((hasCert || serverBlocks.some((server) => listenPorts(server.block).includes(443))) && !hasHeaders) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.nginx.missingSecurityHeaders,
          path: file.path,
          line: 1,
          message: "the TLS server does not send the baseline security headers",
          evidence: ["missing Strict-Transport-Security or X-Content-Type-Options", "add both headers to the TLS server"],
          symbol: "security-headers",
          severity: "info",
        }),
      )
    }

    if (serverBlocks.length > 0 && !/^\s*client_max_body_size\s+/m.test(masked)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.nginx.missingClientMaxBody,
          path: file.path,
          line: 1,
          message: "client_max_body_size is not set",
          evidence: ["nginx defaults to 1m and rejects larger uploads with 413", "set an explicit body limit"],
          symbol: "client-max-body",
          severity: "info",
        }),
      )
    }

    if (serverBlocks.length > 0 && !/^\s*limit_req_zone\s+\S+/m.test(masked)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.nginx.noRateLimit,
          path: file.path,
          line: 1,
          message: "nginx has no request rate limit",
          evidence: ["declare limit_req_zone and apply limit_req in the server/location"],
          symbol: "rate-limit",
        }),
      )
    }

    if (serverBlocks.length > 0 && !/^\s*(?:proxy_read_timeout|proxy_connect_timeout|proxy_send_timeout|send_timeout|keepalive_timeout)\s+/m.test(masked)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.nginx.noTimeout,
          path: file.path,
          line: 1,
          message: "nginx has no upstream or connection timeout",
          evidence: ["set proxy_read_timeout/proxy_connect_timeout/send_timeout"],
          symbol: "timeout",
        }),
      )
    }
  }
  return findings
}
