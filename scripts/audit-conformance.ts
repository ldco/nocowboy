#!/usr/bin/env bun
/**
 * Language pack and adapter conformance gate.
 *
 * Fails when a shipped pack cannot be loaded, a pack or adapter fails its
 * conformance suite, or the `(language, ruleId)` registry has a duplicate,
 * invalid semver, invalid scope or a missing fixture. Adding a pack without a
 * conformance suite is refused earlier, at registry construction; this command
 * is the repository-level check that CI runs.
 *
 * Usage:
 *   bun scripts/audit-conformance.ts
 */

import { join } from "node:path"
import { PACK_CATALOG } from "../packages/opencode/src/nocowboy/audit/languages/catalog"
import { runShippedConformance } from "../packages/opencode/src/nocowboy/audit/languages/conformance-report"
import {
  assertRuleRegistryClean,
  isLanguagePackRule,
  ruleFixtureKey,
  RuleLintError,
  type RuleFixture,
  type RuleLintIssue,
} from "../packages/opencode/src/nocowboy/audit/languages/lint"
import { createLanguagePackRegistry } from "../packages/opencode/src/nocowboy/audit/languages/registry"
import { STACK_CATALOG, implementedStackIds } from "../packages/opencode/src/nocowboy/audit/stacks/catalog"
import { createStackPackRegistry } from "../packages/opencode/src/nocowboy/audit/stacks/registry"
import { StackPackConformanceError } from "../packages/opencode/src/nocowboy/audit/stacks/conformance"
import { stackRuleId } from "../packages/opencode/src/nocowboy/audit/stacks/types"
import { CORE_RULES } from "../packages/opencode/src/nocowboy/audit/registry"
import { INFRA_ADAPTERS } from "../packages/opencode/src/nocowboy/audit/infra/adapters"
import { runShippedInfraConformance } from "../packages/opencode/src/nocowboy/audit/infra/registry"

const root = join(import.meta.dir, "..")
const report = await runShippedConformance({ root })
const infraIssues = runShippedInfraConformance()

const packs = createLanguagePackRegistry()
const fixtures = new Map<string, RuleFixture>()
for (const descriptor of PACK_CATALOG) {
  const pack = await packs.load(descriptor.language)
  if (!pack) continue
  for (const rule of pack.rules) {
    fixtures.set(ruleFixtureKey(descriptor.language, `language/${descriptor.language}/${rule.id}`), rule.examples)
  }
}

// Stack packs are gated by the same conformance suite: detection, catalog
// metadata, bad/good fixtures, corpus and prompt. Their rules join the same
// registry lint, so a stack rule without a fixture is refused here too.
const stackRegistry = createStackPackRegistry()
const stackIssues: string[] = []
const registeredStackIds = stackRegistry.ids()
const implemented = new Set(implementedStackIds())
for (const entry of STACK_CATALOG) {
  if (entry.implemented !== implemented.has(entry.id)) {
    stackIssues.push(`catalog [${entry.id}] implemented flag does not match the loader set`)
  }
}
if (registeredStackIds.length === 0) stackIssues.push("catalog: no stack pack loader is registered")
for (const id of registeredStackIds) {
  try {
    const pack = await stackRegistry.load(id)
    if (!pack) {
      stackIssues.push(`registry [${id}] loader returned no pack`)
      continue
    }
    for (const rule of pack.rules) {
      fixtures.set(ruleFixtureKey(pack.language, stackRuleId(pack.id, rule.id)), {
        bad: rule.examples.bad,
        good: rule.examples.good,
      })
    }
  } catch (error) {
    if (error instanceof StackPackConformanceError) {
      for (const issue of error.issues) stackIssues.push(`conformance [${issue.check}] ${issue.pack}: ${issue.detail}`)
    } else {
      throw error
    }
  }
}

let lintIssues: RuleLintIssue[] = []
try {
  assertRuleRegistryClean(CORE_RULES, fixtures, {
    requireFixtures: (rule) => isLanguagePackRule(rule) || rule.id.startsWith("stack/"),
  })
} catch (error) {
  if (error instanceof RuleLintError) lintIssues = [...error.issues]
  else throw error
}

for (const issue of report.issues) {
  console.error(`conformance [${issue.check}] ${issue.language}: ${issue.detail}`)
}
for (const issue of lintIssues) {
  console.error(`registry lint [${issue.code}] ${issue.language}/${issue.ruleId}: ${issue.detail}`)
}
for (const issue of infraIssues) {
  console.error(`devops conformance [${issue.check}] ${issue.adapter}: ${issue.detail}`)
}
for (const issue of stackIssues) console.error(`stack ${issue}`)

if (!report.passed || lintIssues.length > 0 || infraIssues.length > 0 || stackIssues.length > 0) {
  console.error(
    `\n❌ conformance failed: ${report.issues.length} pack/adapter issue(s), ${lintIssues.length} lint issue(s), ${infraIssues.length} devops issue(s), ${stackIssues.length} stack issue(s)`,
  )
  process.exitCode = 1
} else {
  console.log(
    `✅ conformance passed: ${report.packs.length} language pack(s), ${registeredStackIds.length} stack pack(s), ${report.adapters.length} language adapter(s), ${INFRA_ADAPTERS.length} devops adapter(s), ${CORE_RULES.length} registered rule(s)`,
  )
}
