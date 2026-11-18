// Market rows built from the adapter audits (API, DB, devops, deps, perf, quality).

import type { MarketDomainInput } from "../../market-report"
import { confirmedCount, domainInput, holeCount, type MarketDomainSources } from "./market-input"

export function apiDomain(sources: MarketDomainSources): MarketDomainInput {
  const { api, failures } = sources
  return domainInput(
    "api",
    api ? "API" : undefined,
    {
      files: api ? api.coverage.files : null,
      findings: api ? api.findings.length : 0,
      confirmed: api ? confirmedCount(api.findings) : 0,
      holes: api ? holeCount(api.coverage.entries, api.unsupported.length) : 0,
    },
    failures,
  )
}

export function databaseDomain(sources: MarketDomainSources): MarketDomainInput {
  const { database, failures } = sources
  return domainInput(
    "db",
    database ? "Database" : undefined,
    {
      files: database ? database.coverage.files : null,
      findings: database ? database.findings.length : 0,
      confirmed: database ? confirmedCount(database.findings) : 0,
      holes: database ? holeCount(database.coverage.entries, database.manual.length + database.unsupported.length) : 0,
    },
    failures,
  )
}

export function devopsDomain(sources: MarketDomainSources): MarketDomainInput {
  const { devops, failures } = sources
  return domainInput(
    "devops",
    devops ? "DevOps" : undefined,
    {
      files: devops ? devops.coverage.files : null,
      findings: devops ? devops.findings.length : 0,
      confirmed: devops ? confirmedCount(devops.findings) : 0,
      holes: devops ? holeCount(devops.coverage.entries, devops.unsupported.length) : 0,
    },
    failures,
  )
}

export function depsDomain(sources: MarketDomainSources): MarketDomainInput {
  const { deps, failures } = sources
  return domainInput(
    "deps",
    deps ? "Dependency audit (supply chain)" : undefined,
    {
      files: null,
      findings: deps ? deps.findings.length : 0,
      confirmed: deps ? confirmedCount(deps.findings) : 0,
      holes: deps ? deps.unchecked.length : 0,
    },
    failures,
  )
}

export function perfDomain(sources: MarketDomainSources): MarketDomainInput {
  const { performance, failures } = sources
  return domainInput(
    "perf",
    performance ? "Performance" : undefined,
    {
      files: performance ? performance.coverage.files : null,
      findings: performance ? performance.findings.length : 0,
      confirmed: performance ? confirmedCount(performance.findings) : 0,
      holes: performance
        ? holeCount(performance.coverage.entries, performance.unbudgeted.length + performance.failures.length)
        : 0,
    },
    failures,
  )
}

export function codeQualityDomain(sources: MarketDomainSources): MarketDomainInput {
  const { codeQuality, failures } = sources
  return domainInput(
    "code-quality",
    codeQuality ? "Code quality" : undefined,
    {
      files: null,
      findings: codeQuality ? codeQuality.findings : 0,
      confirmed: codeQuality ? codeQuality.confirmed : 0,
      holes: codeQuality ? codeQuality.unchecked.length : 0,
    },
    failures,
  )
}
