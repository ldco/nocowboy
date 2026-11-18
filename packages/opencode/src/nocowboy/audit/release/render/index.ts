// The report body: every section in the order the artifact prints them.

import { headerSection, marketSection, runSummarySection } from "./summary"
import { overviewSection, domainsSection } from "./overview"
import { selfReexportsSection, findingsSection, coverageSection } from "./findings"
import { baselineSection, precisionSection } from "./metrics"
import { adversarialSection, costSection, reproductionSection } from "./closing"
import type { AuditReportData } from "../types/data"

export function renderAuditReport(data: AuditReportData): string {
  return [
    ...headerSection(data),
    ...marketSection(data),
    ...runSummarySection(data),
    ...overviewSection(data),
    ...domainsSection(data),
    ...selfReexportsSection(data),
    ...findingsSection(data),
    ...coverageSection(data),
    ...baselineSection(data),
    ...precisionSection(data),
    ...adversarialSection(data),
    ...costSection(data),
    ...reproductionSection(data),
  ].join("\n")
}
