/**
 * PuppetMaster 4 profile catalog.
 *
 * Rule ids, the A–G rulebook mapping and the RISE link are data. The profile
 * does not keep a second copy of the PM4 rules: `docs/contributing/pm4-style-rules.md`
 * and `AGENTS.md` stay authoritative, and the mapping only says which shipped
 * RISE check instantiates each letter.
 *
 * Pure data plus registry descriptors.
 */

import type { DomainRuleDescriptor } from "../../contract/domain/types"
import { RISE_RULE_IDS } from "../../rules/architecture/catalog"

const PM4_RULE_VERSION = "1.0.0"

/** Rules owned by the PM4 profile; never universal pillars. */
export const PM4_RULE_IDS = {
  gateFailed: "pm4/gate-failed",
  mcpEntry: "pm4/mcp-entry",
  capacitorInsecure: "pm4/capacitor-insecure",
} as const

function rule(id: string, scope: string): DomainRuleDescriptor {
  return {
    language: "any",
    id,
    version: PM4_RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
  }
}

/** Registry entries appended to `CORE_RULES`; append-only. */
export const PM4_RULES: readonly DomainRuleDescriptor[] = [
  rule(PM4_RULE_IDS.gateFailed, "PuppetMaster 4 native project gate exited non-zero"),
  rule(PM4_RULE_IDS.mcpEntry, "PuppetMaster 4 config declares the retired puppetmaster MCP server"),
  rule(
    PM4_RULE_IDS.capacitorInsecure,
    "Capacitor config weakens the native shell (appId, webDir, androidScheme, allowMixedContent)",
  ),
]

/** The RISE domain this profile links to; rendered verbatim in the report. */
export const PM4_RISE_FEATURE = "audit-domain-rise-architecture"

/** Canonical PM4 rulebook; read, never copied into the profile. */
export const PM4_RULEBOOK_PATH = "docs/contributing/pm4-style-rules.md"
export const PM4_AGENTS_PATH = "AGENTS.md"

export interface Pm4RulebookSection {
  /** PM4 rulebook letter. */
  id: string
  title: string
  /** Shipped RISE/quality checks that instantiate this letter. */
  ruleIds: readonly string[]
}

/**
 * PM4 A–G mapped to checks that already exist. The profile reports this
 * mapping; it does not re-implement any of the checks.
 */
export const PM4_RULEBOOK: readonly Pm4RulebookSection[] = [
  { id: "A", title: "one owner / single source of truth", ruleIds: [RISE_RULE_IDS.configAsData, "graph/dead-exports"] },
  { id: "B", title: "configuration is data", ruleIds: [RISE_RULE_IDS.configAsData] },
  {
    id: "C",
    title: "no type escape hatches",
    ruleIds: ["quality-ratchet/as-any", "quality-ratchet/non-null-assertion", "language/typescript/ts-suppress-type-checking"],
  },
  {
    id: "D",
    title: "validate at the trust boundary",
    ruleIds: ["boundary/unvalidated-input", RISE_RULE_IDS.webCsrfMissing, RISE_RULE_IDS.webCookieInsecure, RISE_RULE_IDS.webCspAbsent],
  },
  {
    id: "E",
    title: "size and complexity budgets",
    ruleIds: ["structure/file-length", "structure/function-length", "structure/cyclomatic-complexity"],
  },
  { id: "F", title: "no duplicated logic", ruleIds: ["duplication/normalized-ast"] },
  {
    id: "G",
    title: "dependency direction and declared deps",
    ruleIds: ["graph/import-cycles", "graph/layer-violations", RISE_RULE_IDS.undeclaredDependency],
  },
]
