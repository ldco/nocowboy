/**
 * PuppetMaster 4 report section.
 *
 * One section names the detected stack packs, the native gates and their real
 * evidence, the Capacitor posture (including every unchecked native check),
 * the A–G rulebook and its link to the RISE architecture domain. It never says
 * "compliant": a gate is pass/fail/missing/unchecked and a native check is
 * explicitly unchecked when static text cannot prove it.
 *
 * Pure: formatting only.
 */

import { renderFindingDetail } from "../../report"
import { PM4_RISE_FEATURE, PM4_RULEBOOK } from "./puppetmaster-rules"
import type { PuppetMasterAuditResult } from "./puppetmaster-types"

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

function gateCounts(result: PuppetMasterAuditResult): string {
  const count = (status: string) => result.gates.outcomes.filter((outcome) => outcome.status === status).length
  const notRun = count("not-run")
  return `pass ${count("pass")}, fail ${count("fail")}, missing ${count("missing")}, unchecked ${count("unchecked")}${notRun > 0 ? `, not-run ${notRun} (execution is opt-in: --puppetmaster)` : ""}`
}

function stackLine(result: PuppetMasterAuditResult): string {
  return result.static.stacks.map((pack) => `${pack.id}=${pack.status}`).join(", ")
}

function gateTable(result: PuppetMasterAuditResult): string[] {
  const lines = ["| gate | command | status | evidence |", "| --- | --- | --- | --- |"]
  for (const outcome of result.gates.outcomes) {
    lines.push(
      `| \`${outcome.script}\` | \`${outcome.command.join(" ")}\` | ${outcome.status} | ${cell(outcome.evidence[0] ?? "")} |`,
    )
  }
  return lines
}

function capacitorLines(result: PuppetMasterAuditResult): string[] {
  const capacitor = result.static.capacitor
  if (!capacitor.detected) return ["capacitor: not detected"]
  const unchecked = capacitor.checks.filter((check) => check.status === "unchecked").map((check) => check.id)
  const failed = capacitor.checks.filter((check) => check.status === "fail").map((check) => check.id)
  return [
    `capacitor: config \`${capacitor.configPath ?? "unknown"}\`; appId=${capacitor.appId ?? "missing"}, webDir=${capacitor.webDir ?? "missing"}, androidScheme=${capacitor.androidScheme ?? "missing"}, allowMixedContent=${String(capacitor.allowMixedContent)}; native build=${capacitor.nativeBuild}`,
    `capacitor failed checks: ${failed.length > 0 ? failed.join(", ") : "none"}`,
    `capacitor unchecked checks: ${unchecked.length > 0 ? unchecked.join(", ") : "none"}`,
  ]
}

function rulebookLine(result: PuppetMasterAuditResult): string {
  const rulebook = result.static.rulebook
  return `rulebook: \`${rulebook.path}\` ${rulebook.present ? "present" : "not in this scan"} (A–G mapped below); \`${rulebook.agentsPath}\` ${rulebook.agentsPresent ? "present" : "not in this scan"}; RISE domain: \`${PM4_RISE_FEATURE}\``
}

function rulebookTable(): string[] {
  const lines = ["| PM4 rule | meaning | checks |", "| --- | --- | --- |"]
  for (const section of PM4_RULEBOOK) {
    lines.push(`| ${section.id} | ${section.title} | ${section.ruleIds.map((id) => `\`${id}\``).join(", ")} |`)
  }
  return lines
}

/** Render the `## PuppetMaster 4 profile` section. */
export function renderPuppetMasterSection(result: PuppetMasterAuditResult | undefined, maxFindings = 20): string[] {
  if (!result) return []
  const lines = ["## PuppetMaster 4 profile", ""]
  lines.push(`detected: ${result.detection.evidence.join("; ")}`)
  lines.push(`native gates: ${gateCounts(result)}`)
  lines.push(`stack packs: ${stackLine(result)}`)
  lines.push(...capacitorLines(result))
  lines.push(rulebookLine(result))
  lines.push("")
  lines.push(...gateTable(result))
  lines.push("")
  lines.push(...rulebookTable())
  lines.push("")
  lines.push("Enforcement: advisory. The native PM4 gates are authoritative; gate execution is opt-in, a missing gate is unchecked, and a gate that did not run is unchecked, not a pass.")
  lines.push("")
  lines.push(`Findings (${result.findings.length}):`)
  if (result.findings.length === 0) {
    lines.push("none")
  } else {
    for (const finding of result.findings.slice(0, maxFindings)) {
      for (const line of renderFindingDetail(finding)) lines.push(`  ${line}`)
    }
    if (result.findings.length > maxFindings) lines.push(`  … ${result.findings.length - maxFindings} more finding(s)`)
  }
  return lines
}
