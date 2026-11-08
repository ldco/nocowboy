/**
 * Web artifact profile.
 *
 * This is where PM4's S-pillar specifics live: CSRF, cookies, CSP and CORS.
 * They are web checks, not universal RISE checks — the pillar keeps the
 * property ("validate input, encode output"), the profile names the mechanism.
 *
 * The checks are text-structural and conservative. A missing CSP is a
 * `hypothesis` because a reverse proxy may set the header outside the scanned
 * tree; an insecure cookie flag is `confirmed` because the literal is the
 * server's own declaration.
 *
 * Pure: no filesystem.
 */

import {
  balancedRegion,
  extensionOf,
  lineAt,
  normalizePath,
  type SourceFile,
} from "../../contract/domain/source"
import { CONFIG_RULE_IDS, scanApiConfig } from "../../contract/api/config"
import type { AuditFinding } from "../../finding"
import { RISE_RULE_IDS } from "../../rules/architecture/catalog"
import { riseFinding } from "../../rules/architecture/finding"
import { declaresAny, hasFileNamed, readManifests } from "./manifest"
import type { ProfileDefinition, ProfileScanResult } from "./types"

const WEB_DEPENDENCIES = [
  "svelte",
  "@sveltejs/kit",
  "next",
  "nuxt",
  "react-dom",
  "vue",
  "astro",
  "@remix-run/react",
  "@remix-run/node",
  "express",
  "fastify",
  "hono",
  "koa",
] as const

const WEB_CONFIG_FILES = [
  "svelte.config.js",
  "svelte.config.ts",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "nuxt.config.ts",
  "astro.config.mjs",
  "astro.config.ts",
] as const

const CSP_MARKER = /content-security-policy|contentSecurityPolicy|default-src/i
const HTML_DOCUMENT = /<!doctype\s+html|<html[\s>]/i
const STATE_CHANGING_FORM = /<form\b[^>]*\bmethod\s*=\s*["']?post[^>]*>([\s\S]*?)<\/form>/gi
const CSRF_FIELD = /name\s*=\s*["'](?:csrf|_csrf|csrf_token|authenticity_token|csrfmiddlewaretoken|__requestverificationtoken)["']/i
const SET_COOKIE = /set-cookie\s*:/i
const INSECURE_COOKIE_FLAG = /\b(?:httpOnly|secure)\s*:\s*false\b/
const SERIALIZE_CALL = /\b(?:serialize|cookie\.serialize)\s*\(/g
const COOKIE_FLAGS = ["httponly", "secure", "samesite"]

function isCode(path: string): boolean {
  return ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "py", "go", "rb", "php"].includes(
    extensionOf(path),
  )
}

function isHtml(path: string): boolean {
  return ["html", "htm", "svelte", "vue", "jsx", "tsx"].includes(extensionOf(path))
}

function webFiles(files: readonly SourceFile[]): SourceFile[] {
  return files.filter((file) => isHtml(file.path) || (isCode(file.path) && /(?:server|route|app|cookie|middleware|layout)/i.test(file.path)))
}

function detectWeb(files: readonly SourceFile[]): { detected: boolean; evidence: string[] } {
  const evidence: string[] = []
  const dependencies = declaresAny(files, WEB_DEPENDENCIES)
  if (dependencies.length > 0) evidence.push(`framework dependency: ${dependencies.join(", ")}`)
  const configs = hasFileNamed(files, WEB_CONFIG_FILES)
  if (configs.length > 0) evidence.push(`framework config: ${configs.join(", ")}`)
  const documents = files
    .filter((file) => isHtml(file.path) && HTML_DOCUMENT.test(file.source))
    .map((file) => normalizePath(file.path))
  if (documents.length > 0) evidence.push(`HTML document: ${documents.slice(0, 3).join(", ")}`)
  return { detected: evidence.length > 0, evidence }
}

function cookieFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!isCode(file.path)) continue
    const path = normalizePath(file.path)
    const lines = file.source.split("\n")
    lines.forEach((line, index) => {
      if (INSECURE_COOKIE_FLAG.test(line)) {
        findings.push(
          riseFinding({
            ruleId: RISE_RULE_IDS.webCookieInsecure,
            severity: "error",
            confidence: "confirmed",
            path,
            line: index + 1,
            symbol: `cookie:${index + 1}`,
            message: "cookie is configured with an insecure flag",
            evidence: [`${path}:${index + 1} ${line.trim()}`, "HttpOnly and Secure must never be disabled"],
          }),
        )
      }
      if (!SET_COOKIE.test(line)) return
      const lower = line.toLowerCase()
      if (COOKIE_FLAGS.every((flag) => lower.includes(flag))) return
      findings.push(
        riseFinding({
          ruleId: RISE_RULE_IDS.webCookieInsecure,
          severity: "error",
          confidence: "confirmed",
          path,
          line: index + 1,
          symbol: `set-cookie:${index + 1}`,
          message: "Set-Cookie header lacks HttpOnly/Secure/SameSite",
          evidence: [`${path}:${index + 1} ${line.trim()}`, "a session cookie needs HttpOnly, Secure and SameSite"],
        }),
      )
    })
    for (const match of file.source.matchAll(SERIALIZE_CALL)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      const lower = region.toLowerCase()
      if (COOKIE_FLAGS.every((flag) => lower.includes(flag))) continue
      findings.push(
        riseFinding({
          ruleId: RISE_RULE_IDS.webCookieInsecure,
          severity: "error",
          confidence: "confirmed",
          path,
          line: lineAt(file.source, match.index ?? 0),
          symbol: `serialize:${lineAt(file.source, match.index ?? 0)}`,
          message: "cookie serialization omits HttpOnly/Secure/SameSite",
          evidence: [
            `${path}:${lineAt(file.source, match.index ?? 0)} serialize options`,
            "a cookie must set httpOnly, secure and sameSite explicitly",
          ],
        }),
      )
    }
  }
  return findings
}

function csrfFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!isHtml(file.path)) continue
    const path = normalizePath(file.path)
    for (const match of file.source.matchAll(STATE_CHANGING_FORM)) {
      const body = match[1] ?? ""
      if (CSRF_FIELD.test(match[0] ?? "") || CSRF_FIELD.test(body)) continue
      findings.push(
        riseFinding({
          ruleId: RISE_RULE_IDS.webCsrfMissing,
          severity: "error",
          confidence: "confirmed",
          path,
          line: lineAt(file.source, match.index ?? 0),
          symbol: `form:${lineAt(file.source, match.index ?? 0)}`,
          message: "POST form has no CSRF token field",
          evidence: [
            `${path}:${lineAt(file.source, match.index ?? 0)} form method=post`,
            "no csrf/_csrf/csrf_token/authenticity_token field in the form",
          ],
        }),
      )
    }
  }
  return findings
}

function cspFindings(files: readonly SourceFile[]): AuditFinding[] {
  if (files.some((file) => CSP_MARKER.test(file.source))) return []
  const framework = declaresAny(files, WEB_DEPENDENCIES)
  if (framework.length === 0) return []
  const manifest = readManifests(files)[0]
  const path = manifest?.path ?? normalizePath(files[0]?.path ?? "package.json")
  return [
    riseFinding({
      ruleId: RISE_RULE_IDS.webCspAbsent,
      severity: "info",
      confidence: "hypothesis",
      path,
      line: 1,
      symbol: "content-security-policy",
      message: "web application declares no Content-Security-Policy",
      evidence: [`framework detected: ${framework.join(", ")}`, "no CSP header, meta tag or framework policy was found"],
    }),
  ]
}

function scanWeb(files: readonly SourceFile[]): ProfileScanResult {
  const relevant = webFiles(files)
  const cors = scanApiConfig(files).findings.filter(
    (finding) => finding.ruleId === CONFIG_RULE_IDS.corsWildcardCredentials,
  )
  const findings = [...cookieFindings(relevant), ...csrfFindings(relevant), ...cspFindings(files), ...cors]
  return {
    findings,
    files: relevant.length,
    ranChecks: [
      RISE_RULE_IDS.webCookieInsecure,
      RISE_RULE_IDS.webCsrfMissing,
      RISE_RULE_IDS.webCspAbsent,
      CONFIG_RULE_IDS.corsWildcardCredentials,
    ],
  }
}

export const WEB_PROFILE: ProfileDefinition = {
  id: "web",
  title: "Web application",
  instantiates: "S as CSRF/CSP/cookie/CORS controls; I as form and route ergonomics",
  implemented: true,
  checks: [
    {
      ruleId: RISE_RULE_IDS.webCookieInsecure,
      pillar: "S",
      source: "rise",
      summary: "cookie is missing HttpOnly/Secure/SameSite",
    },
    {
      ruleId: RISE_RULE_IDS.webCsrfMissing,
      pillar: "S",
      source: "rise",
      summary: "state-changing form has no CSRF token",
    },
    {
      ruleId: RISE_RULE_IDS.webCspAbsent,
      pillar: "S",
      source: "rise",
      summary: "web app has no Content-Security-Policy",
    },
    {
      ruleId: CONFIG_RULE_IDS.corsWildcardCredentials,
      pillar: "S",
      source: "reused",
      summary: "CORS wildcard origin combined with credentials",
    },
  ],
  detect: detectWeb,
  scan: scanWeb,
}

