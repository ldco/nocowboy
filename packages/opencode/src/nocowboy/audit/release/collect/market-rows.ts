// The scan-produced market domains: UI, design, security and legal.

import type { MarketDomainInput } from "../../market-report"
import { UI_SECTION_HEADING } from "../../ui/report"
import { LEGAL_SECTION_HEADING } from "../../legal/report"
import { confirmedCount, domainInput, type MarketDomainSources } from "./market-input"
import {
  apiDomain,
  codeQualityDomain,
  databaseDomain,
  depsDomain,
  devopsDomain,
  perfDomain,
} from "./market-rows-adapters"

function uiDomain(sources: MarketDomainSources): MarketDomainInput {
  const { ui, failures } = sources
  return domainInput(
    "ui-ux",
    ui ? UI_SECTION_HEADING.slice(3) : undefined,
    {
      files: ui ? ui.stats.files : null,
      findings: ui ? ui.findings.length : 0,
      confirmed: ui ? confirmedCount(ui.findings) : 0,
      holes: ui ? ui.unchecked.length : 0,
    },
    failures,
  )
}

function designDomain(sources: MarketDomainSources): MarketDomainInput {
  const { design, failures } = sources
  return domainInput(
    "design",
    design ? "Design & Styles" : undefined,
    {
      files: design ? design.coverage.files : null,
      findings: design ? design.findings.length : 0,
      confirmed: design ? confirmedCount(design.findings) : 0,
      holes: design ? design.coverage.unchecked.length + design.coverage.uncoveredVisuals.length : 0,
    },
    failures,
  )
}

function securityDomain(sources: MarketDomainSources): MarketDomainInput {
  const { security, failures } = sources
  return domainInput(
    "security",
    security ? "Security" : undefined,
    {
      files: null,
      findings: security ? security.findings : 0,
      confirmed: security ? security.confirmed : 0,
      holes: security ? security.unchecked.length : 0,
    },
    failures,
  )
}

function legalDomain(sources: MarketDomainSources): MarketDomainInput {
  const { legal, failures } = sources
  return domainInput(
    "legal",
    legal ? LEGAL_SECTION_HEADING.slice(3) : undefined,
    {
      files: legal ? legal.stats.files : null,
      findings: legal ? legal.findings.length : 0,
      confirmed: legal ? confirmedCount(legal.findings) : 0,
      holes: legal ? legal.stats.uncheckedControls : 0,
    },
    failures,
  )
}

export function marketDomains(sources: MarketDomainSources): MarketDomainInput[] {
  return [
    uiDomain(sources),
    designDomain(sources),
    securityDomain(sources),
    legalDomain(sources),
    apiDomain(sources),
    databaseDomain(sources),
    devopsDomain(sources),
    depsDomain(sources),
    perfDomain(sources),
    codeQualityDomain(sources),
  ]
}
