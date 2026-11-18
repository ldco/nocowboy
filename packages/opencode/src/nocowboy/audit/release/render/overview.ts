// Findings by language, rule and rule domain, then the domain sections.

import { renderMarkdownTable } from "../../markdown"
import { groupFindingsByLanguage } from "../../report"
import { renderCodeQualitySection } from "../../rules/code-quality-report"
import { renderDevopsSection } from "../../rules/devops"
import { renderPerfSection } from "../../perf/index"
import { renderNoCowboySection } from "../../stacks/profiles/nocowboy"
import { renderStackSection, renderRustGuiSection } from "../../stacks/report"
import { renderLegalSection } from "../../legal/report"
import { renderDesignSection } from "../../design/report"
import { renderUiSection } from "../../ui/report"
import { renderSecuritySection } from "../../rules/security"
import { renderApiSection } from "../../contract/api"
import { renderDatabaseSection } from "../../rules/database"
import { renderPuppetMasterSection } from "../../stacks/profiles/puppetmaster-report"
import { domainRows, ruleRows } from "./labels"
import type { AuditReportData } from "../types/data"

export function overviewSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Findings by language")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["language", "findings"],
      groupFindingsByLanguage(data.confirmed.concat(data.hypothesis)).map((group) => [
        group.language,
        String(group.findings.length),
      ]),
      ["left", "right"],
    ),
  )
  lines.push("")
  lines.push("## Findings by rule")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["rule", "findings", "confirmed"],
      ruleRows(data.confirmed.concat(data.hypothesis)).map((row) => [
        `\`${row.ruleId}\``,
        String(row.count),
        String(row.confirmed),
      ]),
      ["left", "right", "right"],
    ),
  )
  lines.push("")
  lines.push("## Findings by domain")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["domain", "findings", "confirmed"],
      domainRows(data.confirmed.concat(data.hypothesis)).map((row) => [
        `\`${row.domain}\``,
        String(row.count),
        String(row.confirmed),
      ]),
      ["left", "right", "right"],
    ),
  )
  lines.push("")
  return lines
}
export function domainsSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push(...renderCodeQualitySection(data.codeQuality))
  lines.push("")
  lines.push(...renderDevopsSection(data.devops))
  if (data.performance) {
    lines.push("")
    lines.push(...renderPerfSection(data.performance))
  }
  lines.push(...renderNoCowboySection(data.nocowboy))
  if (data.stacks && data.stacks.length > 0) lines.push(...renderStackSection(data.stacks))
  if (data.rustGui && data.rustGui.length > 0) lines.push(...renderRustGuiSection(data.rustGui))
  lines.push(...renderLegalSection(data.legal))
  lines.push(...renderDesignSection(data.design))
  lines.push(...renderUiSection(data.ui))
  lines.push(...renderSecuritySection(data.security))
  if (data.api) {
    lines.push("")
    lines.push(...renderApiSection(data.api))
  }
  if (data.database) {
    lines.push("")
    lines.push(...renderDatabaseSection(data.database))
  }
  if (data.puppetMaster) {
    lines.push(...renderPuppetMasterSection(data.puppetMaster))
  }
  lines.push("")
  return lines
}
