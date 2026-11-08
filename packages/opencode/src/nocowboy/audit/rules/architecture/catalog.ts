/**
 * The RISE + KISS architecture catalog.
 *
 * `RISE_PILLARS` is the tool-agnostic contract: one entry per property with
 * the checks that implement it and the corpus cases that prove them. Web
 * security is a *profile* (`stacks/profiles/web.ts`), never a pillar: CSRF,
 * CSP and cookies appear only in the web profile's check list.
 *
 * `RISE_RULES` is the registry tail for the checks this domain implements
 * itself. Reused checks (`structure/*`, `quality-ratchet/*`, `graph/*`,
 * `duplication/*`, `deps/*`, `boundary/*`, language packs) stay owned by their
 * existing modules and are referenced by id.
 *
 * Pure data plus registry descriptors.
 */

import type { DomainRuleDescriptor } from "../../contract/domain/types"
import { BOUNDARY_RULE_ID } from "../boundary"
import { DEPS_RULE_IDS } from "../../deps/findings"
import { STRUCTURE_RULE_IDS } from "../structure"
import { CODE_QUALITY_RULE_IDS, REUSED_QUALITY_RULE_IDS } from "../code-quality"
import type { RisePillar } from "./types"

/**
 * Ids of reused graph/duplication detectors, literal here on purpose: importing
 * their modules would make `registry.ts -> catalog.ts -> graph.ts -> registry.ts`
 * an import cycle. A rule id is a stable string, so citing it does not need the
 * module that owns it.
 */
const DUPLICATION_RULE_ID = "duplication/normalized-ast"
const GRAPH_RULE_IDS = {
  deadExports: "graph/dead-exports",
  layerViolations: "graph/layer-violations",
  importCycles: "graph/import-cycles",
} as const

export const RISE_RULE_IDS = {
  configAsData: "rise/config-as-data",
  bcAlias: "rise/bc-alias",
  undeclaredDependency: "rise/undeclared-dependency",
  layoutWaste: "rise/layout-waste",
  nonIdempotentRetry: "rise/non-idempotent-retry",
  webCookieInsecure: "rise/web-cookie-insecure",
  webCsrfMissing: "rise/web-csrf-missing",
  webCspAbsent: "rise/web-csp-absent",
  cliSecretInArgv: "rise/cli-secret-in-argv",
  cliSecretInLog: "rise/cli-secret-in-log",
  cliEscapeInjection: "rise/cli-escape-injection",
  mcpToolWithoutSchema: "rise/mcp-tool-without-schema",
} as const

/** Rule ids of the language-independent security pack checks RISE reuses. */
export const RISE_SECURITY_PACK_RULE_IDS = {
  asAny: REUSED_QUALITY_RULE_IDS.asAny,
  nonNull: REUSED_QUALITY_RULE_IDS.nonNullAssertion,
  emptyCatch: REUSED_QUALITY_RULE_IDS.emptyCatch,
  floatingPromise: REUSED_QUALITY_RULE_IDS.floatingPromise,
  processExit: "quality-ratchet/process-exit",
  unawaited: REUSED_QUALITY_RULE_IDS.unawaitedAsyncCall,
  suppressTypeChecking: "language/typescript/ts-suppress-type-checking",
  hardcodedSecret: "language/typescript/ts-hardcoded-secret",
} as const

function rule(id: string, scope: string): DomainRuleDescriptor {
  return {
    language: "any",
    id,
    version: "1.0.0",
    scope,
    detector: "deterministic",
    autofixable: false,
  }
}

/** Registry entries appended to `CORE_RULES`; never rewritten in place. */
export const RISE_RULES: readonly DomainRuleDescriptor[] = [
  rule(RISE_RULE_IDS.configAsData, "config/settings module exporting a mutable binding"),
  rule(RISE_RULE_IDS.bcAlias, "backward-compatibility alias, bridge or deprecated re-export"),
  rule(RISE_RULE_IDS.undeclaredDependency, "import of a package absent from the project manifest"),
  rule(RISE_RULE_IDS.layoutWaste, "committed build artifact: minified bundle or source map"),
  rule(RISE_RULE_IDS.nonIdempotentRetry, "retry of a side-effecting write without an idempotency guard"),
  rule(RISE_RULE_IDS.webCookieInsecure, "cookie without HttpOnly/Secure/SameSite or configured insecure"),
  rule(RISE_RULE_IDS.webCsrfMissing, "state-changing HTML form without a CSRF token field"),
  rule(RISE_RULE_IDS.webCspAbsent, "web application with no Content-Security-Policy declaration"),
  rule(RISE_RULE_IDS.cliSecretInArgv, "secret passed to a child process through argv"),
  rule(RISE_RULE_IDS.cliSecretInLog, "secret written to a log or the terminal"),
  rule(RISE_RULE_IDS.cliEscapeInjection, "untrusted terminal output written without an escape helper"),
  rule(RISE_RULE_IDS.mcpToolWithoutSchema, "MCP/agent tool registered without an input schema"),
]

/**
 * The contract. Corpus ids refer to `precision/corpus/rise/cases.json`; the
 * test suite proves each id exists, has the right verdict, and that every
 * expected rule belongs to the pillar it is cited under.
 */
export const RISE_PILLARS: readonly RisePillar[] = [
  {
    id: "R",
    title: "Reliable",
    definition:
      "Deterministic, fail-closed, recoverable, idempotent and atomic. A failure is surfaced, never swallowed; a retried write cannot duplicate its effect; shutdown and resume leave the artifact consistent.",
    checks: [
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.emptyCatch, source: "reused", mode: "in-memory", summary: "an empty catch swallows the failure" },
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.processExit, source: "reused", mode: "in-memory", summary: "a library exits the process instead of failing closed" },
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.unawaited, source: "reused", mode: "in-memory", summary: "an async call is started and never observed" },
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.floatingPromise, source: "reused", mode: "in-memory", summary: "a promise is dropped, so its rejection is lost" },
      { ruleId: RISE_RULE_IDS.nonIdempotentRetry, source: "rise", mode: "in-memory", summary: "a retried write has no idempotency guard" },
    ],
    corpus: ["rise-r-clean", "rise-r-defect"],
  },
  {
    id: "I",
    title: "Intuitive / Lazy DX",
    definition:
      "Predictable, discoverable and composable with one obvious owner. Configuration is data, errors say what to do, primitives are canonical and a fresh checkout reproduces the environment.",
    checks: [
      { ruleId: RISE_RULE_IDS.configAsData, source: "rise", mode: "in-memory", summary: "configuration is mutable code, not data" },
      { ruleId: CODE_QUALITY_RULE_IDS.staleTodo, source: "reused", mode: "in-memory", summary: "a TODO marks documentation that no longer matches" },
      { ruleId: CODE_QUALITY_RULE_IDS.magicNumber, source: "reused", mode: "in-memory", summary: "a business constant is an unnamed literal" },
    ],
    corpus: ["rise-i-clean", "rise-i-defect"],
  },
  {
    id: "S",
    title: "Secure",
    definition:
      "Trust boundaries are explicit, input is validated where it enters, output is encoded where it leaves, privileges are least, secrets are managed and the supply chain is verified. Web controls are one profile of this property, not its definition.",
    checks: [
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.asAny, source: "reused", mode: "in-memory", summary: "an as-any assertion escapes the type system" },
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.nonNull, source: "reused", mode: "in-memory", summary: "a non-null assertion turns a checked path into an unchecked one" },
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.suppressTypeChecking, source: "reused", mode: "in-memory", summary: "a type-check suppression hides an incompatibility" },
      { ruleId: RISE_SECURITY_PACK_RULE_IDS.hardcodedSecret, source: "reused", mode: "in-memory", summary: "a credential is committed in source" },
      { ruleId: "quality-ratchet/raw-child-process", source: "reused", mode: "in-memory", summary: "a child process runs without a restricted command contract" },
      { ruleId: BOUNDARY_RULE_ID, source: "reused", mode: "in-memory", summary: "a trust boundary accepts unvalidated input" },
    ],
    corpus: ["rise-s-clean", "rise-s-defect"],
  },
  {
    id: "E",
    title: "Efficient",
    definition:
      "Work has a measured budget. CPU, memory, network and disk are spent on the task, duplication is removed, and no abstraction is paid for that does not feed a property.",
    checks: [
      { ruleId: STRUCTURE_RULE_IDS.fileLength, source: "reused", mode: "in-memory", summary: "a file grows past its budget" },
      { ruleId: STRUCTURE_RULE_IDS.functionLength, source: "reused", mode: "project", summary: "a function grows past its budget" },
      { ruleId: STRUCTURE_RULE_IDS.cyclomaticComplexity, source: "reused", mode: "project", summary: "a branch set grows past its budget" },
      { ruleId: DUPLICATION_RULE_ID, source: "reused", mode: "project", summary: "the same logic exists twice" },
      { ruleId: RISE_RULE_IDS.layoutWaste, source: "rise", mode: "in-memory", summary: "a build artifact is committed beside its source" },
    ],
    corpus: ["rise-e-clean", "rise-e-defect"],
  },
  {
    id: "KISS",
    title: "Keep it simple",
    definition:
      "Native platform first, the minimum dependency set, no invented abstraction. An entity is admissible only when it feeds RISE; DEFER is not excess, and simplicity is not a licence to skip a safety invariant.",
    checks: [
      { ruleId: RISE_RULE_IDS.undeclaredDependency, source: "rise", mode: "in-memory", summary: "source imports a package the manifest does not declare" },
      { ruleId: DEPS_RULE_IDS.unused, source: "reused", mode: "project", summary: "a declared dependency is never used" },
      { ruleId: GRAPH_RULE_IDS.deadExports, source: "reused", mode: "project", summary: "an exported symbol has no consumer" },
    ],
    corpus: ["rise-kiss-clean", "rise-kiss-defect"],
  },
  {
    id: "ZERO-BC",
    title: "Zero backward compatibility",
    definition:
      "Remove, do not bridge. There is no alias, shim, deprecated re-export or double code path that keeps a superseded shape alive; the migration is the change.",
    checks: [
      { ruleId: RISE_RULE_IDS.bcAlias, source: "rise", mode: "in-memory", summary: "a compatibility alias or deprecated bridge is retained" },
    ],
    corpus: ["rise-zero-bc-clean", "rise-zero-bc-defect"],
  },
  {
    id: "SOLID",
    title: "Honest SOLID",
    definition:
      "SRP, ISP and DIP hold: one reason to change, narrow interfaces, dependencies point inward. OCP is intentionally not enforced because zero-BC forbids extension points kept for old behaviour; LSP is proven by contracts, not by inheritance.",
    checks: [
      { ruleId: STRUCTURE_RULE_IDS.fileLength, source: "reused", mode: "in-memory", summary: "a module owns too many responsibilities" },
      { ruleId: STRUCTURE_RULE_IDS.functionLength, source: "reused", mode: "project", summary: "one function owns too many responsibilities" },
      { ruleId: GRAPH_RULE_IDS.layerViolations, source: "reused", mode: "project", summary: "a dependency points against the declared layering" },
      { ruleId: GRAPH_RULE_IDS.importCycles, source: "reused", mode: "project", summary: "two modules depend on each other" },
    ],
    corpus: ["rise-solid-clean", "rise-solid-defect"],
    excluded: [
      { check: "open-closed principle", reason: "zero-BC deliberately forbids extension points kept for superseded behaviour" },
      { check: "Liskov substitution", reason: "proven by runtime contracts and review, not textually" },
    ],
  },
]
