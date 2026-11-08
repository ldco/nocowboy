/**
 * CLI/TUI artifact profile.
 *
 * NoCowboy itself is this profile: terminal escape injection, secrets in argv
 * or logs, and untrusted output written straight to the terminal. None of these
 * is a universal RISE check; they instantiate S (and R for process behaviour)
 * for programs whose output surface is a terminal.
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
import { buildCodeMask, isCode as isCodePosition } from "../../contract/text"
import type { AuditFinding } from "../../finding"
import { RISE_RULE_IDS } from "../../rules/architecture/catalog"
import { riseFinding } from "../../rules/architecture/finding"
import { declaresAny, readManifests, sourceMatches } from "./manifest"
import type { ProfileDefinition, ProfileScanResult } from "./types"

const CLI_DEPENDENCIES = [
  "commander",
  "yargs",
  "cliffy",
  "@cliffy/command",
  "ink",
  "@opentui/core",
  "@opentui/solid",
  "blessed",
  "prompts",
  "inquirer",
] as const

const CODE_EXTENSIONS = ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "py", "go", "rs", "rb"]

function isCode(path: string): boolean {
  return CODE_EXTENSIONS.includes(extensionOf(path))
}

function detectCli(files: readonly SourceFile[]): { detected: boolean; evidence: string[] } {
  const evidence: string[] = []
  const withBin = readManifests(files).filter((manifest) => manifest.bin)
  if (withBin.length > 0) evidence.push(`manifest bin: ${withBin.map((manifest) => manifest.path).join(", ")}`)
  const dependencies = declaresAny(files, CLI_DEPENDENCIES)
  if (dependencies.length > 0) evidence.push(`CLI dependency: ${dependencies.join(", ")}`)
  const markers = sourceMatches(files, /process\.(?:argv|stdout\.write|stderr\.write)|Deno\.args/)
  if (markers.length > 0) evidence.push(`process marker: ${markers.slice(0, 3).join(", ")}`)
  return { detected: evidence.length > 0, evidence }
}

const CHILD_PROCESS_CALL = /\b(?:execSync|exec|spawn|spawnSync)\s*\(|Bun\.spawn\s*\(/g
const SECRET_ARG = /--(?:password|passwd|token|secret|api[-_]?key|access[-_]?token)(?:=|\s|["'])/i
const SECRET_NAME = /\b(?:password|passwd|secret|token|apiKey|accessToken|refreshToken)\b/

const LOG_CALL = /\b(?:console\.(?:log|info|warn|error|debug)|logger\.(?:info|debug|warn|error|log))\s*\(/
const TERMINAL_WRITE = /process\.(?:stdout|stderr)\.write\s*\(|console\.(?:log|error|warn)\s*\(/g
const UNTRUSTED_NAME = /\b(?:input|raw|untrusted|output|content|message)\b/
const ESCAPE_HELPER = /(?:escape|sanitize|stripAnsi|clean)\w*\s*\(/

function argvSecretFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!isCode(file.path)) continue
    const path = normalizePath(file.path)
    for (const match of file.source.matchAll(CHILD_PROCESS_CALL)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      if (!SECRET_ARG.test(region)) continue
      findings.push(
        riseFinding({
          ruleId: RISE_RULE_IDS.cliSecretInArgv,
          severity: "error",
          confidence: "confirmed",
          path,
          line: lineAt(file.source, match.index ?? 0),
          symbol: `argv:${lineAt(file.source, match.index ?? 0)}`,
          message: "a secret is passed to a child process through argv",
          evidence: [
            `${path}:${lineAt(file.source, match.index ?? 0)} child process arguments`,
            "argv is visible in the process table and shell history",
          ],
        }),
      )
    }
  }
  return findings
}

/**
 * Blank comments and strings, preserving length and newlines. A log call is
 * code; a secret *identifier* passed to it is code. The word "token" inside the
 * message string is documentation, not a leaked value.
 */
function maskStyle(path: string): "c" | "hash" {
  return ["py", "rb", "php"].includes(extensionOf(path)) ? "hash" : "c"
}

function maskedLines(source: string, style: "c" | "hash"): string[] {
  const mask = buildCodeMask(source, style)
  const chars = source.split("")
  for (let index = 0; index < chars.length; index++) {
    if (chars[index] !== "\n" && !isCodePosition(mask, index)) chars[index] = " "
  }
  return chars.join("").split("\n")
}

function logSecretFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!isCode(file.path)) continue
    const path = normalizePath(file.path)
    const lines = file.source.split("\n")
    const codeLines = maskedLines(file.source, maskStyle(file.path))
    lines.forEach((line, index) => {
      const code = codeLines[index] ?? ""
      if (!LOG_CALL.test(code)) return
      if (!SECRET_NAME.test(code)) return
      if (ESCAPE_HELPER.test(code)) return
      findings.push(
        riseFinding({
          ruleId: RISE_RULE_IDS.cliSecretInLog,
          severity: "error",
          confidence: "confirmed",
          path,
          line: index + 1,
          symbol: `log-secret:${index + 1}`,
          message: "a secret is written to a log or the terminal",
          evidence: [`${path}:${index + 1} ${line.trim()}`, "logs and terminal scrollback are not a secret store"],
        }),
      )
    })
  }
  return findings
}

function escapeInjectionFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!isCode(file.path)) continue
    const path = normalizePath(file.path)
    for (const match of file.source.matchAll(TERMINAL_WRITE)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      for (const interpolation of region.matchAll(/\$\{([^}]+)\}/g)) {
        const expression = interpolation[1] ?? ""
        if (!UNTRUSTED_NAME.test(expression) || ESCAPE_HELPER.test(expression)) continue
        findings.push(
          riseFinding({
            ruleId: RISE_RULE_IDS.cliEscapeInjection,
            severity: "error",
            confidence: "hypothesis",
            path,
            line: lineAt(file.source, match.index ?? 0),
            symbol: `terminal:${lineAt(file.source, match.index ?? 0)}`,
            message: "untrusted output is written to the terminal without escaping",
            evidence: [
              `${path}:${lineAt(file.source, match.index ?? 0)} interpolates ${expression.trim()}`,
              "terminal escape sequences in untrusted output can rewrite the screen or the clipboard",
            ],
          }),
        )
        break
      }
    }
  }
  return findings
}

function scanCli(files: readonly SourceFile[]): ProfileScanResult {
  const code = files.filter((file) => isCode(file.path))
  const findings = [
    ...argvSecretFindings(code),
    ...logSecretFindings(code),
    ...escapeInjectionFindings(code),
  ]
  return {
    findings,
    files: code.length,
    ranChecks: [
      RISE_RULE_IDS.cliSecretInArgv,
      RISE_RULE_IDS.cliSecretInLog,
      RISE_RULE_IDS.cliEscapeInjection,
    ],
  }
}

export const CLI_PROFILE: ProfileDefinition = {
  id: "cli",
  title: "CLI / TUI",
  instantiates: "S as terminal-output and secret handling; R as child-process and signal behaviour",
  implemented: true,
  checks: [
    {
      ruleId: RISE_RULE_IDS.cliSecretInArgv,
      pillar: "S",
      source: "rise",
      summary: "secret passed through child-process argv",
    },
    {
      ruleId: RISE_RULE_IDS.cliSecretInLog,
      pillar: "S",
      source: "rise",
      summary: "secret written to a log or the terminal",
    },
    {
      ruleId: RISE_RULE_IDS.cliEscapeInjection,
      pillar: "S",
      source: "rise",
      summary: "untrusted output written without terminal escaping",
    },
  ],
  detect: detectCli,
  scan: scanCli,
}
