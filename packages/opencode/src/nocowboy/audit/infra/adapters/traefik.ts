/**
 * Traefik adapter.
 *
 * Reads static (entrypoints, API/dashboard, TLS defaults) and dynamic (routers,
 * services, middlewares) configuration. The checks cover an insecure dashboard,
 * a dashboard router on the plain entrypoint, a missing HTTP-to-HTTPS redirect,
 * a TLS block with no certificate resolver, a deprecated minimum TLS version,
 * a single-backend service (SPOF) and a skipped upstream certificate check.
 */

import type { AuditFinding } from "../../finding"
import { INFRA_RULE_IDS } from "../rules"
import { configBlock, infraFinding, maskHashComments, allLineMatches } from "../checks"
import type { InfraAdapter, InfraFile } from "../types"
import { isTraefikFile } from "../detect"

function lineOf(source: string, index: number): number {
  return source.slice(0, Math.max(0, index)).split("\n").length
}

function indentBlock(source: string, keyIndex: number, keyIndent: number): string {
  const afterKey = source.indexOf("\n", keyIndex)
  if (afterKey === -1) return ""
  let end = afterKey + 1
  while (end < source.length) {
    const nextEnd = source.indexOf("\n", end)
    const stop = nextEnd === -1 ? source.length : nextEnd
    const line = source.slice(end, stop)
    if (line.trim() !== "") {
      const indent = line.length - line.trimStart().length
      if (indent <= keyIndent) break
    }
    end = nextEnd === -1 ? source.length : nextEnd + 1
  }
  return source.slice(afterKey + 1, end)
}

interface SectionEntry {
  name: string
  block: string
  index: number
}

function sectionEntries(source: string, section: string): SectionEntry[] {
  const match = new RegExp(`^\\s*${section}\\s*:\\s*$`, "m").exec(source)
  if (!match || match.index === undefined) return []
  const body = indentBlock(source, match.index, match[0].length - match[0].trimStart().length)
  const entries: SectionEntry[] = []
  for (const child of body.matchAll(/^(\s+)([A-Za-z0-9_.-]+)\s*:\s*$/gm)) {
    const name = child[2] ?? ""
    const indent = (child[1] ?? "").length
    const index = (match.index ?? 0) + (child.index ?? 0)
    entries.push({ name, block: indentBlock(body, child.index ?? 0, indent), index })
  }
  return entries
}

function routers(source: string): SectionEntry[] {
  return sectionEntries(source, "routers").filter((entry) => /(?:rule|entryPoints|service|tls|middlewares)\s*:/.test(entry.block))
}

function services(source: string): SectionEntry[] {
  return sectionEntries(source, "services").filter((entry) => /loadBalancer\s*:/.test(entry.block))
}

export const TRAEFIK_ADAPTER: InfraAdapter = {
  id: "traefik",
  title: "Traefik",
  category: "edge",
  tools: ["traefik"],
  matches: isTraefikFile,
  analyze: analyzeTraefikFiles,
  conformance: {
    defect: [
      {
        path: "traefik.yml",
        source: [
          "api:",
          "  insecure: true",
          "entryPoints:",
          "  web:",
          '    address: ":80"',
          "  websecure:",
          '    address: ":443"',
          "    http:",
          "      tls:",
          "        minVersion: VersionTLS11",
          "",
        ].join("\n"),
      },
      {
        path: "dynamic.yml",
        source: [
          "http:",
          "  routers:",
          "    dashboard:",
          "      rule: Host(`traefik.example.com`)",
          "      entryPoints: [web]",
          "      service: api@internal",
          "    api:",
          "      rule: Host(`api.example.com`)",
          "      service: api",
          "      tls: {}",
          "  services:",
          "    api:",
          "      loadBalancer:",
          "        servers:",
          '          - url: "http://10.0.0.1:8080"',
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "traefik.yml",
        source: [
          "api:",
          "  dashboard: true",
          "entryPoints:",
          "  web:",
          '    address: ":80"',
          "    http:",
          "      redirections:",
          "        entryPoint:",
          "          to: websecure",
          "  websecure:",
          '    address: ":443"',
          "    http:",
          "      tls:",
          "        certResolver: letsencrypt",
          "        minVersion: VersionTLS12",
          "",
        ].join("\n"),
      },
      {
        path: "dynamic.yml",
        source: [
          "http:",
          "  routers:",
          "    dashboard:",
          "      rule: Host(`traefik.example.com`)",
          "      entryPoints: [websecure]",
          "      middlewares: [auth]",
          "      service: api@internal",
          "    api:",
          "      rule: Host(`api.example.com`)",
          "      service: api",
          "      middlewares: [secure-headers, api-ratelimit]",
          "      tls:",
          "        certResolver: letsencrypt",
          "  middlewares:",
          "    secure-headers:",
          "      headers:",
          "        stsSeconds: 31536000",
          "        contentTypeNosniff: true",
          "    api-ratelimit:",
          "      rateLimit:",
          "        average: 100",
          "        burst: 50",
          "  services:",
          "    api:",
          "      loadBalancer:",
          "        servers:",
          '          - url: "https://10.0.0.1:8443"',
          '          - url: "https://10.0.0.2:8443"',
          "serversTransport:",
          "  forwardingTimeouts:",
          "    dialTimeout: 5s",
          "    responseHeaderTimeout: 10s",
          "",
        ].join("\n"),
      },
    ],
  },
}

function analyzeTraefikFiles(files: readonly InfraFile[]): AuditFinding[] {
  const traefikFiles = files.filter(isTraefikFile)
  const corpus = traefikFiles.map((file) => file.source).join("\n")
  const hasCertResolver = /certResolver\s*[:=]/.test(corpus)
  const hasSecurityHeaders = /(?:headers|stsSeconds|contentTypeNosniff|customResponseHeaders)\s*:/.test(corpus)
  const hasRateLimit = /rateLimit\s*:/.test(corpus)
  const hasTimeout = /(?:respondingTimeouts|forwardingTimeouts|serversTransport|readTimeout|writeTimeout|idleTimeout|dialTimeout)\s*:/.test(corpus)
  const findings: AuditFinding[] = []

  for (const file of traefikFiles) {
    const masked = maskHashComments(file.source)
    for (const hit of allLineMatches(masked, /^\s*insecure\s*:\s*true\s*$/im)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.insecureDashboard,
          path: file.path,
          line: hit.line,
          message: "the Traefik API/dashboard is served on an insecure entrypoint",
          evidence: ["api.insecure: true", "publish the dashboard behind TLS and forward-auth"],
          symbol: "insecure-dashboard",
          severity: "error",
        }),
      )
    }
    for (const hit of allLineMatches(masked, /^\s*insecure\s*=\s*true\s*$/im)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.insecureDashboard,
          path: file.path,
          line: hit.line,
          message: "the Traefik API/dashboard is served on an insecure entrypoint",
          evidence: ["[api] insecure = true", "publish the dashboard behind TLS and forward-auth"],
          symbol: "insecure-dashboard",
          severity: "error",
        }),
      )
    }

    const webEntry = masked.match(/^\s*web\s*:\s*\n\s+address\s*:\s*["']?:80["']?/m)
    if (webEntry) {
      const hasRedirect = /^\s*redirections\s*:/m.test(masked)
      if (!hasRedirect) {
        findings.push(
          infraFinding({
            ruleId: INFRA_RULE_IDS.traefik.missingTlsRedirect,
            path: file.path,
            line: lineOf(file.source, webEntry.index ?? 0),
            message: "the web entrypoint has no redirect to the TLS entrypoint",
            evidence: ["web entrypoint on :80 without redirections", "redirect web to websecure"],
            symbol: "tls-redirect",
          }),
        )
      }
    }

    for (const hit of allLineMatches(masked, /minVersion\s*:\s*["']?(?:VersionTLS10|VersionTLS11)["']?/gim)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.weakTls,
          path: file.path,
          line: hit.line,
          message: "the minimum TLS version is deprecated",
          evidence: [hit.match[0].trim(), "set minVersion to VersionTLS12 or newer"],
          symbol: "weak-tls",
          severity: "error",
        }),
      )
    }

    for (const hit of allLineMatches(masked, /^\s*insecureSkipVerify\s*:\s*true\s*$/im)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.insecureSkipVerify,
          path: file.path,
          line: hit.line,
          message: "Traefik skips upstream certificate verification",
          evidence: ["insecureSkipVerify: true", "a compromised upstream cannot be distinguished from the real one"],
          symbol: "insecure-skip-verify",
          severity: "error",
        }),
      )
    }

    for (const match of masked.matchAll(/^\s*tls\s*:\s*\{\s*\}\s*$/gm)) {
      if (hasCertResolver) continue
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.noCertResolver,
          path: file.path,
          line: lineOf(file.source, match.index ?? 0),
          message: "a router enables TLS with no certificate resolver",
          evidence: ["tls: {}", "configure a certResolver or mount a default certificate"],
          symbol: "cert-resolver",
        }),
      )
    }

    for (const router of routers(masked)) {
      if (!/(?:dashboard|api@internal)/i.test(router.name)) continue
      if (!/entryPoints\s*:\s*\[?\s*["']?web["']?\s*(?:[,\]]|$)/i.test(router.block)) continue
      if (/middlewares\s*:/.test(router.block)) continue
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.dashboardExposed,
          path: file.path,
          line: lineOf(file.source, router.index),
          message: `dashboard router ${router.name} is exposed on the plain entrypoint`,
          evidence: [`router ${router.name} uses entryPoint web`, "move the dashboard to the TLS entrypoint and add auth middleware"],
          symbol: `dashboard:${router.name}`,
          severity: "error",
        }),
      )
    }

    for (const service of services(masked)) {
      const backends = [...service.block.matchAll(/^\s*-\s*url\s*:/gm)].length
      if (backends !== 1) continue
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.singleReplica,
          path: file.path,
          line: lineOf(file.source, service.index),
          message: `service ${service.name} has a single backend (SPOF)`,
          evidence: [`service ${service.name} declares one server`, "add a second backend or a health-checked pool"],
          symbol: `service:${service.name}`,
        }),
      )
    }
  }

  const first = traefikFiles[0]
  if (first) {
    if (!hasSecurityHeaders) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.missingSecurityHeaders,
          path: first.path,
          line: 1,
          message: "Traefik sets no security response headers",
          evidence: ["add a headers middleware with stsSeconds and contentTypeNosniff"],
          symbol: "security-headers",
          severity: "info",
        }),
      )
    }
    if (!hasRateLimit) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.noRateLimit,
          path: first.path,
          line: 1,
          message: "Traefik has no rate-limit middleware",
          evidence: ["add a rateLimit middleware and attach it to the public router"],
          symbol: "rate-limit",
        }),
      )
    }
    if (!hasTimeout) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.traefik.noTimeout,
          path: first.path,
          line: 1,
          message: "Traefik declares no responding or forwarding timeout",
          evidence: ["set respondingTimeouts or serversTransport.forwardingTimeouts"],
          symbol: "timeout",
        }),
      )
    }
  }
  return findings
}
