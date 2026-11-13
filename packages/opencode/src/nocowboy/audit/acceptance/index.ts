/**
 * Release acceptance for the audit program: a checklist, not a claim.
 *
 * 1.27.0 is a release that says "the audit works". This module turns that
 * sentence into checks over the actual repository, one verdict per acceptance
 * criterion. Nothing here restates a registry: domains, StackPacks, report
 * paths, titles, the evidence invariant and the quality gate are imported from
 * the modules that ship them, so a change to the code changes the verdict.
 *
 * Three rules make the checklist honest:
 *
 *   - `pass` needs evidence produced by the tree, never by this file;
 *   - `fail` means the release claim is false for the tree it was checked on;
 *   - `unchecked` means the claim could not be measured here (a native gate that
 *     did not run, an artifact that was never written), and it carries the
 *     reason. `unchecked` is never rendered as clean and never folded into
 *     `pass`; the overall verdict is `incomplete`, not `accepted`.
 *
 * A fourth status, `manual`, exists for a criterion no code can decide; the
 * feature page uses it, the checks below never do.
 */

import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, posix } from "node:path"
import { isAuditFinding, type AuditFinding } from "../finding"
import { isAuditArtifactTarget } from "../artifacts"
import { INFRA_ADAPTERS } from "../infra/adapters"
import { MARKET_DOMAINS } from "../market-report"
import { evidenceViolations } from "../quality-gate/evidence"
import { HARNESS_PROFILES } from "../quality-gate/profiles"
import { evaluateReleaseQualityGate, type ReleaseQualityGate } from "../quality-gate/release"
import { measureStackCorpus, type StackCorpusReport } from "../quality-gate/stack-corpus"
import { completionReportPath, fullReportPath, reportTitleFor } from "../release-report"
import { REQUIRED_CORPUS_DOMAINS, type ScopeMetrics } from "../quality-gate/coverage"
import { AUDIT_DOMAINS } from "../routing/domains"
import { runSemanticCorpus, type SemanticCorpusRun } from "../semantic/corpus"
import { STACK_CATALOG, type StackCatalogEntry } from "../stacks/catalog"
import { detectStacks, type StackDetectionInput } from "../stacks/detect"
import { PUPPETMASTER_PROFILE } from "../stacks/profiles/puppetmaster"
import { MOBILE_STACK_IDS, type StackDetectionResult } from "../stacks/types"

export type CheckStatus = "pass" | "fail" | "unchecked" | "manual"

export interface AcceptanceCheck {
  id: string
  title: string
  /** Acceptance criteria of the release item this check decides. */
  ac: readonly string[]
  status: CheckStatus
  /** Why the check is not `pass`; required for every other status. */
  reason?: string
  /** What the tree proves; never empty for `pass`. */
  evidence: readonly string[]
}

export interface ReleaseAcceptance {
  /** Release version the checklist certifies. */
  version: string
  root: string
  checks: readonly AcceptanceCheck[]
  verdict: "accepted" | "rejected" | "incomplete"
  summary: { pass: number; fail: number; unchecked: number; manual: number }
  /** `id: reason` for every failed check. */
  failures: readonly string[]
  /** `id: reason` for every unchecked or manual check. */
  gaps: readonly string[]
}

/** Filesystem seam: the checker reads a tree through it, tests substitute one. */
export interface FileProbe {
  exists(path: string): boolean
  read(path: string): string | undefined
  /** Names inside a repo-relative directory; empty when it is absent. */
  list(dir: string): string[]
}

/** The same date renders both report kinds, so their paths are comparable. */
const PAIR_PROBE_DATE = "2000-01-01"

const BACKSLASH = String.fromCharCode(92)
const SLASH = String.fromCharCode(47)

export interface ReportPair {
  /** Repository-relative markdown paths. */
  project: string
  completion: string
  projectTitle: string
  completionTitle: string
}

export interface PublishedArtifact {
  /** Repository-relative `docs/audit/<date>-project-audit.*` files. */
  project: readonly string[]
  /** Repository-relative `docs/audit/<date>-completion-audit.*` files. */
  completion: readonly string[]
  /** Newest project JSON sidecar, when it exists and parses. */
  sidecar?: {
    path: string
    confirmed: readonly unknown[]
    metrics: ScopeMetrics | null
    harness: { detected: boolean; checkedArtifacts: number }
  }
  /** Why the newest sidecar could not be read. */
  error?: string
}

export interface SubstrateModule {
  feature: string
  path: string
}

/**
 * The 1.26.0 audit substrate the release depends on. A release acceptance on a
 * tree without it must reject: the 1.27.0 layer alone is a deterministic scan.
 */
export const AUDIT_SUBSTRATE: readonly SubstrateModule[] = [
  { feature: "audit-context-engine", path: "packages/opencode/src/nocowboy/audit/context/index.ts" },
  { feature: "audit-semantic-live-agent", path: "packages/opencode/src/nocowboy/audit/semantic/live.ts" },
  { feature: "audit-semantic-live-verifier", path: "packages/opencode/src/nocowboy/audit/verify/verifier.ts" },
  { feature: "audit-semantic-corpus", path: "packages/opencode/src/nocowboy/audit/semantic/corpus/corpus.ts" },
]

/** The merge gate writes no report: a gate is a decision, not an artifact. */
const MERGE_GATE_MODULE = "packages/opencode/src/nocowboy/audit/merge-gate.ts"

/**
 * Languages the release claims to audit. A language with no implemented pack
 * would make the catalogue a brochure; the check fails instead.
 */
const REQUIRED_STACK_LANGUAGES: readonly string[] = [
  "typescript",
  "python",
  "go",
  "rust",
  "java",
  "php",
  "ruby",
  "csharp",
  "elixir",
  "dart",
]

/**
 * Frameworks the release names, by catalogue id. This is the requirement side
 * of the check, not a copy of the catalogue: a name with no entry is a
 * release/catalogue drift and fails.
 */
const RELEASE_NAMED_PACKS: readonly string[] = [
  "egui",
  "iced",
  "slint",
  "dioxus",
  "leptos",
  "gpui",
  "relm4",
  "tauri",
  "capacitor",
  "flutter",
  "react-native",
  "laravel",
  "symfony",
  "laravel-octane",
  "roadrunner",
  "frankenphp",
  "swoole",
  "phoenix",
]

/**
 * The market report's domains are the release's reading order; two of them
 * (`api`, `db`) share the `api-db` corpus. The map is total by type, so a new
 * market domain cannot be added without deciding its corpus target here.
 */
const MARKET_CORPUS_TARGET: Readonly<Record<string, string>> = {
  "ui-ux": "ui-ux",
  design: "design",
  security: "security",
  legal: "legal",
  api: "api-db",
  db: "api-db",
  devops: "devops",
  deps: "deps",
  perf: "perf",
  "code-quality": "code-quality",
}

/** Infra the release names explicitly: nginx, traefik, k8s and terraform. */
const REQUIRED_INFRA_ADAPTERS: readonly string[] = ["nginx", "traefik", "kubernetes", "terraform"]

/** A superlative the tree cannot prove is a defect, not marketing. */
const SUPERLATIVE = /(?:лучший\s+(?:харнесс|инструмент|аудит|агент)|лучше\s+всех|best\s+(?:harness|coding agent|in[- ]class)|#1\s+(?:harness|agent))/i

/** Documents that make release-facing claims. */
function releaseDocs(version: string): string[] {
  return ["README.md", "README.ru.md", "docs/WHY_NOCOWBOY.md", "docs/ru/WHY_NOCOWBOY.ru.md", `docs/releases/${version}.md`]
}

export interface AcceptanceWorld {
  root: string
  version: string
  run: SemanticCorpusRun
  stackCorpus: StackCorpusReport
  /** The shipped release gate, computed from `run` and `stackCorpus`. */
  gate: ReleaseQualityGate
  catalog: readonly StackCatalogEntry[]
  auditDomains: readonly string[]
  requiredDomains: readonly string[]
  marketDomains: readonly string[]
  mobileStackIds: readonly string[]
  harnessProfiles: readonly string[]
  /** Infra adapters with the size of their clean/bad corpus. */
  infra: readonly { id: string; clean: number; defect: number }[]
  projectProfile: { present: boolean; implemented: boolean; checks: number }
  detect: (input: StackDetectionInput) => StackDetectionResult
  reportPair: ReportPair
  artifacts: PublishedArtifact
  substrate: readonly SubstrateModule[]
  files: FileProbe
}

export function createFileProbe(root: string): FileProbe {
  const absolute = (path: string) => join(root, path)
  return {
    exists(path) {
      try {
        statSync(absolute(path))
        return true
      } catch {
        return false
      }
    },
    read(path) {
      try {
        return readFileSync(absolute(path), "utf-8")
      } catch {
        return undefined
      }
    },
    list(dir) {
      try {
        return readdirSync(absolute(dir)).sort()
      } catch {
        return []
      }
    },
  }
}

/** The newest release note, so the version is a tree fact rather than a flag. */
export function latestReleaseVersion(files: FileProbe): string | undefined {
  const versions = files
    .list("docs/releases")
    .filter((name) => /^\d+\.\d+\.\d+\.md$/.test(name))
    .map((name) => name.slice(0, -3))
  const compare = (left: string, right: string) => {
    const a = left.split(".").map(Number)
    const b = right.split(".").map(Number)
    for (let index = 0; index < 3; index += 1) {
      if (a[index] !== b[index]) return a[index] - b[index]
    }
    return 0
  }
  return versions.sort(compare).at(-1)
}

function toPosixPath(value: string): string {
  return value.split(BACKSLASH).join(SLASH)
}

function reportPairFor(root: string, version: string): ReportPair {
  const rootPath = toPosixPath(root)
  const relative = (path: string) => {
    const posixPath = toPosixPath(path)
    const trimmed = posixPath.startsWith(rootPath) ? posixPath.slice(rootPath.length) : posixPath
    const normalised = posix.normalize(trimmed)
    return normalised.startsWith(SLASH) ? normalised.slice(1) : normalised
  }
  return {
    project: relative(fullReportPath(root, PAIR_PROBE_DATE)),
    completion: relative(completionReportPath(root, PAIR_PROBE_DATE)),
    projectTitle: reportTitleFor("full", version),
    completionTitle: reportTitleFor("completion", version),
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function parseMetrics(value: unknown): ScopeMetrics | null {
  if (!value || typeof value !== "object") return null
  const table = value as Record<string, unknown>
  return {
    precision: numberOrNull(table.precision),
    recall: numberOrNull(table.recall),
    fpsr: numberOrNull(table.fpsr),
    der: numberOrNull(table.der),
    adr: numberOrNull(table.adr),
  }
}

function parseHarness(value: unknown): { detected: boolean; checkedArtifacts: number } {
  if (!value || typeof value !== "object") return { detected: false, checkedArtifacts: 0 }
  const table = value as Record<string, unknown>
  const artifacts = Array.isArray(table.artifacts) ? table.artifacts : []
  const checked = artifacts.filter(
    (artifact) =>
      !!artifact &&
      typeof artifact === "object" &&
      (artifact as Record<string, unknown>).status === "checked",
  )
  return { detected: table.detected === true, checkedArtifacts: checked.length }
}

/** Everything `docs/audit/` holds, plus the newest project sidecar. */
export function publishedArtifacts(files: FileProbe): PublishedArtifact {
  const names = files.list("docs/audit")
  const markdown = names.filter((name) => /^\d{4}-\d{2}-\d{2}-(?:project|completion)-audit\.md$/.test(name))
  const project = markdown.filter((name) => name.endsWith("-project-audit.md")).map((name) => `docs/audit/${name}`)
  const completion = markdown
    .filter((name) => name.endsWith("-completion-audit.md"))
    .map((name) => `docs/audit/${name}`)
  const newest = names.filter((name) => /^\d{4}-\d{2}-\d{2}-project-audit\.json$/.test(name)).sort().at(-1)
  if (!newest) return { project, completion }
  const path = `docs/audit/${newest}`
  const text = files.read(path)
  if (text === undefined) return { project, completion, error: `${path} cannot be read` }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const confirmed = Array.isArray(parsed.confirmed) ? parsed.confirmed : []
    const gate = parsed.qualityGate
    const overall = gate && typeof gate === "object" ? (gate as Record<string, unknown>).overall : undefined
    const metricsSource =
      overall && typeof overall === "object" ? (overall as Record<string, unknown>).metrics : undefined
    return {
      project,
      completion,
      sidecar: {
        path,
        confirmed,
        metrics: parseMetrics(metricsSource),
        harness: parseHarness(parsed.nocowboy),
      },
    }
  } catch (error) {
    return {
      project,
      completion,
      error: `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** A detection input built from one catalogue entry's own declared signals. */
export function detectionInputFor(entry: StackCatalogEntry): StackDetectionInput {
  const paths: string[] = []
  const manifests: { path: string; source: string }[] = []
  const dependency = entry.detection.dependencies[0]
  if (dependency) {
    manifests.push({ path: "package.json", source: JSON.stringify({ dependencies: { [dependency]: "1.0.0" } }) })
    paths.push("package.json")
  }
  const config = entry.detection.configFiles[0]
  if (config) paths.push(config)
  return { paths, manifests }
}

function measure(entry: StackCatalogEntry, detect: AcceptanceWorld["detect"]): StackDetectionResult {
  return detect(detectionInputFor(entry))
}

const PASS_LABEL: Record<CheckStatus, string> = {
  pass: "pass",
  fail: "FAIL",
  unchecked: "unchecked",
  manual: "manual",
}

interface Decision {
  id: string
  title: string
  ac: readonly string[]
  evidence: readonly string[]
  /** The release claim is false for this tree. */
  fail?: readonly string[]
  /** The claim could not be measured here. */
  unchecked?: readonly string[]
  /** No code can decide the criterion. */
  manual?: readonly string[]
}

function decide(input: Decision): AcceptanceCheck {
  const fail = input.fail ?? []
  const unchecked = input.unchecked ?? []
  const manual = input.manual ?? []
  if (fail.length > 0) return { ...input, status: "fail", reason: fail.join("; ") }
  if (unchecked.length > 0) return { ...input, status: "unchecked", reason: unchecked.join("; ") }
  if (manual.length > 0) return { ...input, status: "manual", reason: manual.join("; ") }
  return { ...input, status: "pass" }
}

function gateRows(world: AcceptanceWorld) {
  return new Map(world.gate.domains.map((row) => [row.target, row]))
}

/** 1. Every routing domain has a quality-gate row, and none is silently clean. */
export function checkDomainCorpus(world: AcceptanceWorld): AcceptanceCheck {
  const rows = gateRows(world)
  const fail: string[] = []
  const unmeasured: string[] = []
  for (const domain of world.auditDomains) {
    if (!world.requiredDomains.includes(domain)) fail.push(`routing domain ${domain} has no required corpus row`)
  }
  for (const domain of world.requiredDomains) {
    const row = rows.get(domain)
    if (!row) {
      fail.push(`domain ${domain} has no quality-gate row`)
      continue
    }
    if (row.status !== "covered") unmeasured.push(`domain ${domain}: ${row.reason || "not measured"}`)
  }
  const covered = world.gate.domains.filter((row) => row.status === "covered").length
  return decide({
    id: "domains/corpus",
    title: "Every audit domain has a quality-gate entry and is measured",
    ac: ["AC1"],
    fail,
    unchecked: unmeasured,
    evidence: [`${covered}/${world.gate.domains.length} required domain row(s) covered`],
  })
}

/** 2. The publishable report's domain list maps onto measured corpora. */
export function checkMarketDomains(world: AcceptanceWorld): AcceptanceCheck {
  const rows = gateRows(world)
  const fail: string[] = []
  const unmeasured: string[] = []
  const evidence: string[] = []
  for (const market of world.marketDomains) {
    const target = MARKET_CORPUS_TARGET[market]
    if (!target) {
      fail.push(`market domain ${market} declares no corpus target`)
      continue
    }
    const row = rows.get(target)
    if (!row) {
      fail.push(`market domain ${market} -> corpus ${target} has no row`)
      continue
    }
    if (row.status !== "covered") {
      unmeasured.push(`market domain ${market} -> corpus ${target}: ${row.reason || "not measured"}`)
      continue
    }
    evidence.push(`${market} -> ${target} (${row.cases} case(s))`)
  }
  return decide({
    id: "domains/market",
    title: "Every market-report domain maps to a measured corpus",
    ac: ["AC1"],
    fail,
    unchecked: unmeasured,
    evidence,
  })
}

/** 3. Infra is a domain, not a slogan: the named adapters carry a corpus. */
export function checkInfraAdapters(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const evidence: string[] = []
  for (const id of REQUIRED_INFRA_ADAPTERS) {
    const adapter = world.infra.find((entry) => entry.id === id)
    if (!adapter) {
      fail.push(`infra adapter ${id} is missing`)
      continue
    }
    if (adapter.clean === 0 || adapter.defect === 0) {
      fail.push(`infra adapter ${id} has no clean and defect corpus (${adapter.clean}/${adapter.defect})`)
      continue
    }
    evidence.push(`${id}: ${adapter.clean} clean, ${adapter.defect} defect case(s)`)
  }
  return decide({
    id: "domains/infra",
    title: "nginx, traefik, kubernetes and terraform are audited with a corpus",
    ac: ["AC1"],
    fail,
    evidence,
  })
}

/** 4. Every implemented StackPack has detection data and a covered corpus. */
export function checkStackMatrix(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const unmeasured: string[] = []
  const implemented = world.catalog.filter((entry) => entry.implemented)
  for (const entry of implemented) {
    const signals =
      entry.detection.dependencies.length + entry.detection.configFiles.length + entry.detection.conventions.length
    if (signals === 0) fail.push(`stack ${entry.id} has no detection data`)
    const row = world.gate.packs.find((candidate) => candidate.target === entry.id)
    if (!row) {
      fail.push(`stack ${entry.id} has no quality-gate row`)
      continue
    }
    if (row.status !== "covered") unmeasured.push(`stack ${entry.id}: ${row.reason || "not measured"}`)
  }
  for (const missing of world.stackCorpus.missing) fail.push(`stack ${missing} has no loadable pack`)
  return decide({
    id: "stacks/matrix",
    title: "Every supported StackPack has detection data and a covered corpus",
    ac: ["AC6"],
    fail,
    unchecked: unmeasured,
    evidence: [`${implemented.length} implemented pack(s), ${world.stackCorpus.unimplemented.length} declared-unchecked`],
  })
}

/** 5. The languages and frameworks the release names are actually shipped. */
export function checkStackLanguages(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const unmeasured: string[] = []
  const evidence: string[] = []
  const implemented = world.catalog.filter((entry) => entry.implemented)
  for (const language of REQUIRED_STACK_LANGUAGES) {
    const pack = implemented.find((entry) => entry.language === language)
    if (!pack) {
      fail.push(`language ${language} has no implemented StackPack`)
      continue
    }
    const row = world.gate.packs.find((candidate) => candidate.target === pack.id)
    if (!row) fail.push(`language ${language}: pack ${pack.id} has no quality-gate row`)
    else if (row.status !== "covered") unmeasured.push(`language ${language}: pack ${pack.id} is not corpus-covered`)
    else evidence.push(`${language}: ${pack.id}`)
  }
  for (const id of RELEASE_NAMED_PACKS) {
    const entry = world.catalog.find((candidate) => candidate.id === id)
    if (!entry) {
      fail.push(`the release names ${id} but the catalogue has no entry`)
      continue
    }
    if (entry.implemented) {
      const row = world.gate.packs.find((candidate) => candidate.target === id)
      if (!row) fail.push(`named pack ${id} has no quality-gate row`)
      else if (row.status !== "covered") unmeasured.push(`named pack ${id} is not corpus-covered`)
      else evidence.push(`${id}: supported`)
      continue
    }
    // A declared-but-unimplemented framework is acceptable only when the matrix
    // really reports it unchecked; "declared" must not become a silent clean.
    const result = measure(entry, world.detect)
    if (!result.unsupported.some((candidate) => candidate.id === id)) {
      fail.push(`named pack ${id} is declared but is not reported unchecked on detection`)
      continue
    }
    evidence.push(`${id}: declared, reported unchecked`)
  }
  return decide({
    id: "stacks/languages",
    title: "Named languages and frameworks are implemented or explicitly reported unchecked",
    ac: ["AC6"],
    fail,
    unchecked: unmeasured,
    evidence,
  })
}

/** 6. An unsupported pack is unchecked, never clean and never measured. */
export function checkUnsupportedStacks(world: AcceptanceWorld): AcceptanceCheck {
  const declared = world.catalog.filter((entry) => !entry.implemented && entry.kind === "framework")
  const fail: string[] = []
  for (const entry of declared) {
    const result = measure(entry, world.detect)
    if (!result.unsupported.some((candidate) => candidate.id === entry.id)) {
      fail.push(`unimplemented framework ${entry.id} is not reported unsupported`)
      continue
    }
    if (result.stacks.some((candidate) => candidate.id === entry.id)) {
      fail.push(`unimplemented framework ${entry.id} is reported as a detected stack`)
    }
    if (world.gate.packs.some((candidate) => candidate.target === entry.id)) {
      fail.push(`unimplemented framework ${entry.id} has a quality-gate corpus row`)
    }
  }
  return decide({
    id: "stacks/unsupported",
    title: "An unsupported StackPack is reported unchecked, never clean",
    ac: ["AC6", "AC1"],
    fail,
    evidence: [`${declared.length} declared-but-unimplemented framework(s) detected as unsupported`],
  })
}

/** 7. Mobile: Capacitor, Flutter and React Native are detected and measured. */
export function checkMobileMatrix(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const unmeasured: string[] = []
  const evidence: string[] = []
  for (const id of world.mobileStackIds) {
    const entry = world.catalog.find((candidate) => candidate.id === id)
    if (!entry) {
      fail.push(`mobile pack ${id} is missing from the catalogue`)
      continue
    }
    if (!entry.implemented) {
      fail.push(`mobile pack ${id} is declared but not implemented`)
      continue
    }
    const result = measure(entry, world.detect)
    if (!result.stacks.some((candidate) => candidate.id === id)) {
      fail.push(`mobile pack ${id} is not detected from its own signals`)
      continue
    }
    evidence.push(`${id}: detected from declared signals`)
  }
  const profile = world.gate.profiles.find((row) => row.target === "profile:mobile")
  if (!profile) fail.push("profile:mobile has no quality-gate row")
  else if (profile.status !== "covered") unmeasured.push(`profile:mobile: ${profile.reason || "not measured"}`)
  else evidence.push(`profile:mobile: ${profile.cases} corpus case(s)`)
  return decide({
    id: "mobile/matrix",
    title: "Capacitor, Flutter and React Native are detected and have a corpus",
    ac: ["AC4"],
    fail,
    unchecked: unmeasured,
    evidence,
  })
}

/** 8. Both ProjectProfiles exist; the NoCowboy profile ran on this repository. */
export function checkProjectProfiles(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  if (!world.projectProfile.present) fail.push("the PuppetMaster profile is not registered")
  else if (!world.projectProfile.implemented) fail.push("the PuppetMaster profile is a scaffold, not implemented")
  else if (world.projectProfile.checks === 0) fail.push("the PuppetMaster profile declares no checks")
  const harness = world.artifacts.sidecar?.harness
  const evidence = [`puppetmaster: implemented=${world.projectProfile.implemented}, checks=${world.projectProfile.checks}`]
  if (!harness) {
    return decide({
      id: "profiles/project",
      title: "PuppetMaster and NoCowboy ProjectProfiles exist and run",
      ac: ["AC2", "AC3"],
      fail,
      unchecked: ["no project-audit sidecar proves the NoCowboy profile ran on this tree"],
      evidence,
    })
  }
  if (!harness.detected) fail.push("the NoCowboy profile did not detect this repository")
  if (harness.checkedArtifacts === 0) fail.push("the NoCowboy profile checked no artifact")
  evidence.push(`nocowboy: detected=${harness.detected}, checked artifacts=${harness.checkedArtifacts}`)
  return decide({
    id: "profiles/project",
    title: "PuppetMaster and NoCowboy ProjectProfiles exist and run",
    ac: ["AC2", "AC3"],
    fail,
    evidence,
  })
}

/** 9. The harness's own surfaces (CLI, TUI, MCP, library, web) are measured. */
export function checkHarnessProfiles(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const unmeasured: string[] = []
  const evidence: string[] = []
  for (const profile of world.harnessProfiles) {
    const row = world.gate.profiles.find((candidate) => candidate.target === `nocowboy:${profile}`)
    if (!row) {
      fail.push(`harness profile ${profile} has no quality-gate row`)
      continue
    }
    if (row.status !== "covered") {
      unmeasured.push(`harness profile ${profile}: ${row.reason || "not measured"}`)
      continue
    }
    evidence.push(`nocowboy:${profile} covered by ${row.cases} corpus case(s)`)
  }
  const harness = world.artifacts.sidecar?.harness
  if (!harness) {
    return decide({
      id: "profiles/harness",
      title: "The harness artifact profiles are measured on this repository",
      ac: ["AC3"],
      fail,
      unchecked: ["no project-audit sidecar records the harness profile run"],
      evidence,
    })
  }
  if (!harness.detected) fail.push("the self-audit did not detect the harness")
  if (harness.checkedArtifacts < world.harnessProfiles.length) {
    fail.push(
      `self-audit checked ${harness.checkedArtifacts} artifact(s), fewer than the ${world.harnessProfiles.length} harness profiles`,
    )
  } else {
    evidence.push(`self-audit artifact: ${harness.checkedArtifacts} checked artifact(s)`)
  }
  return decide({
    id: "profiles/harness",
    title: "The harness artifact profiles are measured on this repository",
    ac: ["AC3"],
    fail,
    unchecked: unmeasured,
    evidence,
  })
}

/** 10. A native gate that did not run is unchecked, never a pass. */
export function checkNativeGates(world: AcceptanceWorld): AcceptanceCheck {
  const failed = world.gate.gates.filter((gate) => gate.failed > 0)
  const notRun = world.gate.gates.filter((gate) => gate.notRun > 0)
  return decide({
    id: "native/gates",
    title: "Native gate results are reported, and a gate that did not run is unchecked",
    ac: ["AC2", "AC4"],
    fail: failed.map((gate) => `${gate.profile}: ${gate.failed} failed of ${gate.declared} (${gate.source})`),
    unchecked: notRun.map(
      (gate) => `${gate.profile}: ${gate.declared} declared, ${gate.run} run, ${gate.notRun} not run (${gate.source})`,
    ),
    evidence: world.gate.gates.map(
      (gate) => `${gate.profile}: ${gate.run}/${gate.declared} run, ${gate.failed} failed (${gate.source})`,
    ),
  })
}

/** 11. The two report kinds are different documents by kind, path and title. */
export function checkReportPair(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const pair = world.reportPair
  if (pair.project === pair.completion) fail.push("project and completion reports share one path")
  if (!isAuditArtifactTarget(pair.project)) fail.push(`${pair.project} is not a recognised report artifact path`)
  if (!isAuditArtifactTarget(pair.completion)) fail.push(`${pair.completion} is not a recognised report artifact path`)
  if (!pair.projectTitle.trim()) fail.push("the project report has no title")
  if (!pair.completionTitle.trim()) fail.push("the completion report has no title")
  if (pair.projectTitle === pair.completionTitle) fail.push("both reports render the same title")
  return decide({
    id: "reports/pair",
    title: "project-audit and completion-audit render different artifacts",
    ac: ["AC7"],
    fail,
    evidence: [`${pair.project} — ${pair.projectTitle}`, `${pair.completion} — ${pair.completionTitle}`],
  })
}

/** 12. The published artifacts are the ones the release needs. */
export function checkReportArtifacts(world: AcceptanceWorld): AcceptanceCheck {
  if (world.artifacts.project.length === 0) {
    return decide({
      id: "reports/artifacts",
      title: "Published project and completion artifacts exist under docs/audit",
      ac: ["AC7"],
      fail: ["no docs/audit/<date>-project-audit.md artifact exists"],
      evidence: [],
    })
  }
  const project = world.artifacts.project.at(-1) as string
  if (world.artifacts.completion.length === 0) {
    return decide({
      id: "reports/artifacts",
      title: "Published project and completion artifacts exist under docs/audit",
      ac: ["AC7"],
      unchecked: [
        "no docs/audit/<date>-completion-audit.md artifact exists in this tree; the completion report is written by a completion-audit run and is not committed here",
      ],
      evidence: [project],
    })
  }
  return decide({
    id: "reports/artifacts",
    title: "Published project and completion artifacts exist under docs/audit",
    ac: ["AC7"],
    evidence: [project, world.artifacts.completion.at(-1) as string],
  })
}

/** 13. A merge gate decides; it does not publish a report. */
export function checkMergeGateArtifact(world: AcceptanceWorld): AcceptanceCheck {
  const source = world.files.read(MERGE_GATE_MODULE)
  if (source === undefined) {
    return decide({
      id: "merge-gate/no-artifact",
      title: "The merge gate writes no report artifact",
      ac: ["AC7"],
      fail: [`${MERGE_GATE_MODULE} is missing, so its artifact set cannot be checked`],
      evidence: [],
    })
  }
  const writes = [
    source.includes("docs/audit") ? "docs/audit" : undefined,
    source.includes("writeFileSync") ? "writeFileSync" : undefined,
    source.includes("writeAuditSidecars") ? "writeAuditSidecars" : undefined,
  ].filter((entry): entry is string => entry !== undefined)
  return decide({
    id: "merge-gate/no-artifact",
    title: "The merge gate writes no report artifact",
    ac: ["AC7"],
    fail: writes.map((symbol) => `${MERGE_GATE_MODULE} references ${symbol}`),
    evidence: [`${MERGE_GATE_MODULE}: no report-writing call`],
  })
}

/** 14. The evidence invariant is checked on the published artifact. */
export function checkEvidenceInvariant(world: AcceptanceWorld): AcceptanceCheck {
  const sidecar = world.artifacts.sidecar
  if (!sidecar) {
    return decide({
      id: "evidence/invariant",
      title: "A confirmed finding carries evidence and a repro",
      ac: ["AC1", "AC7"],
      unchecked: [world.artifacts.error ?? "no project-audit JSON sidecar is available to check"],
      evidence: [],
    })
  }
  const findings: AuditFinding[] = []
  const fail: string[] = []
  sidecar.confirmed.forEach((entry, index) => {
    const value = entry as Record<string, unknown> | null
    if (!value || typeof value !== "object") {
      fail.push(`confirmed[${index}] is not an object`)
      return
    }
    if (typeof value.id !== "string" || typeof value.ruleId !== "string" || typeof value.path !== "string") {
      fail.push(`confirmed[${index}] lacks id, ruleId or path`)
      return
    }
    if (typeof value.line !== "number" || typeof value.confidence !== "string") {
      fail.push(`confirmed[${index}] lacks line or confidence`)
      return
    }
    if (!isAuditFinding(value)) {
      fail.push(`confirmed[${index}] is not a complete audit finding`)
      return
    }
    findings.push(value)
  })
  for (const violation of evidenceViolations(findings)) {
    fail.push(`${violation.ruleId} at ${violation.path}:${violation.line} (${violation.problems.join(", ")})`)
  }
  return decide({
    id: "evidence/invariant",
    title: "A confirmed finding carries evidence and a repro",
    ac: ["AC1", "AC7"],
    fail,
    evidence: [`${sidecar.path}: ${findings.length} confirmed finding(s) checked`],
  })
}

function sameMetric(left: number | null, right: number | null): boolean {
  if (left === null || right === null) return left === right
  return Math.abs(left - right) < 1e-6
}

function formatMetrics(metrics: ScopeMetrics): string {
  const value = (entry: number | null) => (entry === null ? "not measured" : entry.toFixed(4))
  return `precision ${value(metrics.precision)} · recall ${value(metrics.recall)} · FPSR ${value(metrics.fpsr)} · DER ${value(metrics.der)} · ADR ${value(metrics.adr)}`
}

/** 15. FPSR, DER and ADR pass only when measured and attached to the artifact. */
export function checkQualityMetrics(world: AcceptanceWorld): AcceptanceCheck {
  const live = world.gate.overall.metrics
  const measured = live !== null && Object.values(live).every((value) => value !== null)
  const id = "quality/attached"
  const title = "FPSR, DER and ADR are measured and attached to the published artifact"
  const ac = ["AC9"]
  if (!measured || live === null) {
    return decide({
      id,
      title,
      ac,
      unchecked: ["the corpus produced no measured FPSR, DER or ADR in this tree"],
      evidence: [world.gate.overall.reason || "gate overall row is unmeasured"],
    })
  }
  const sidecar = world.artifacts.sidecar
  if (!sidecar) {
    return decide({
      id,
      title,
      ac,
      unchecked: [world.artifacts.error ?? "no project-audit JSON sidecar attaches the metrics"],
      evidence: [formatMetrics(live)],
    })
  }
  if (!sidecar.metrics) {
    return decide({
      id,
      title,
      ac,
      unchecked: [`${sidecar.path} records no qualityGate.overall.metrics`],
      evidence: [formatMetrics(live)],
    })
  }
  const attached = sidecar.metrics
  const drift = (["precision", "recall", "fpsr", "der", "adr"] as const).filter((key) =>
    !sameMetric(live[key], attached[key]),
  )
  return decide({
    id,
    title,
    ac,
    fail: drift.length > 0 ? [`${sidecar.path} metrics do not match the tree: ${drift.join(", ")}`] : [],
    evidence: [`live: ${formatMetrics(live)}`, `attached: ${formatMetrics(attached)} (${sidecar.path})`],
  })
}

/** 16. A superlative claim without a measured comparison is refused. */
export function checkSuperiorityClaims(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const scanned: string[] = []
  for (const path of releaseDocs(world.version)) {
    const text = world.files.read(path)
    if (text === undefined) continue
    scanned.push(path)
    if (SUPERLATIVE.test(text)) fail.push(`${path} claims superiority without a measured comparison`)
  }
  return decide({
    id: "claims/superiority",
    title: "No release-facing document claims superiority without metrics",
    ac: ["AC9", "AC11"],
    fail,
    evidence: [`${scanned.length} release-facing document(s) scanned`],
  })
}

const COMPARATIVE_LABEL = new RegExp("codex-level|claude-level|codex.claude level", "i")
const COMPETITOR = new RegExp("codex|claude", "i")

/** 17. A comparative label passes only when a measured comparison exists. */
export function checkComparativeClaims(world: AcceptanceWorld): AcceptanceCheck {
  const claims: string[] = []
  for (const path of releaseDocs(world.version)) {
    const text = world.files.read(path)
    if (text && COMPARATIVE_LABEL.test(text)) claims.push(path)
  }
  const id = "claims/codex-level"
  const title = "A Codex-level or Claude-level label has a measured comparison"
  const ac = ["AC9", "AC17"]
  if (claims.length === 0) {
    return decide({ id, title, ac, evidence: ["no comparative label in the release-facing documents"] })
  }
  const whyPath = "docs/WHY_NOCOWBOY.md"
  const why = world.files.read(whyPath) ?? ""
  const benchmark = linksIn(why)
    .map((target) => posix.normalize(posix.join(posix.dirname(whyPath), target)))
    .find((target) => target.includes("benchmark") && target.endsWith(".md"))
  if (!benchmark) {
    return decide({
      id,
      title,
      ac,
      unchecked: [`${claims.join(", ")} uses a comparative label and no benchmark page exists`],
      evidence: claims,
    })
  }
  const text = world.files.read(benchmark) ?? ""
  const measured = COMPETITOR.test(text) && !text.includes("not measured")
  return decide({
    id,
    title,
    ac,
    unchecked: measured
      ? []
      : [`${claims.join(", ")} uses a comparative label; ${benchmark} states every model-backed cell is not measured`],
    evidence: [benchmark],
  })
}

const BACKTICK = /`([^`\n]+)`/g
const LINK = /\]\(([^)\s]+)\)/g
const PATH_TOKEN = /^(?:packages|scripts|docs|logo|packaging|install)\/|^[\w.-]+\.(?:ts|tsx|js|json|md|sh|toml|lock|svg|yml|yaml)$/
const COLON_TAIL = new RegExp(String.raw`:\d+$`)
const ABSOLUTE_URL = new RegExp("^[a-z]+:", "i")
const LIMITS_MARKER = new RegExp("unchecked|not measured|ограничен", "i")

function anchorsIn(text: string): string[] {
  const out = new Set<string>()
  for (const match of text.matchAll(BACKTICK)) {
    const token = match[1].replace(COLON_TAIL, "").trim()
    if (PATH_TOKEN.test(token)) out.add(token)
  }
  return [...out]
}

function linksIn(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(LINK)) {
    const target = match[1]
    if (target.startsWith("#") || ABSOLUTE_URL.test(target)) continue
    out.push(target)
  }
  return out
}

/** 17. The doc rewrite is present and its code anchors resolve. */
export function checkDocsFacts(world: AcceptanceWorld): AcceptanceCheck {
  const fail: string[] = []
  const evidence: string[] = []
  for (const readme of ["README.md", "README.ru.md"]) {
    if (!world.files.read(readme)) {
      fail.push(`${readme} is missing`)
      continue
    }
    evidence.push(readme)
  }
  if (!world.files.exists("logo/logo.svg")) fail.push("logo/logo.svg is missing")
  const readme = world.files.read("README.md") ?? ""
  if (!readme.includes("logo/logo.svg")) fail.push("README.md does not reference logo/logo.svg")

  const whyPath = "docs/WHY_NOCOWBOY.md"
  const why = world.files.read(whyPath)
  if (!why) {
    fail.push(`${whyPath} is missing`)
  } else {
    const anchors = anchorsIn(why)
    for (const anchor of anchors.filter((candidate) => !world.files.exists(candidate))) {
      fail.push(`WHY anchor ${anchor} does not exist`)
    }
    evidence.push(`${anchors.length} WHY code anchor(s) resolve`)
    const dir = posix.dirname(whyPath)
    const links = linksIn(why).map((target) => posix.normalize(posix.join(dir, target)))
    for (const target of links.filter((candidate) => !world.files.exists(candidate))) {
      fail.push(`WHY link ${target} does not exist`)
    }
    const benchmark = links.find((target) => target.includes("benchmark") && target.endsWith(".md"))
    if (!benchmark) {
      fail.push("WHY links no benchmark page")
    } else {
      const text = world.files.read(benchmark) ?? ""
      if (!text.trim()) fail.push(`benchmark page ${benchmark} is empty`)
      if (!text.includes("not measured")) fail.push(`benchmark page ${benchmark} does not state unmeasured cells`)
      const raw = benchmark.replaceAll(".md", ".json")
      if (!world.files.exists(raw)) fail.push(`benchmark raw data ${raw} is missing`)
      else evidence.push(`${benchmark} with ${raw}`)
    }
  }
  const rootPackage = world.files.read("package.json")
  if (!rootPackage) {
    fail.push("package.json is missing")
  } else {
    try {
      const parsed = JSON.parse(rootPackage) as { scripts?: Record<string, unknown> }
      if (typeof parsed.scripts?.["docs:check"] !== "string") fail.push("package.json has no docs:check script")
      else evidence.push("docs:check script present")
    } catch {
      fail.push("package.json is not valid JSON")
    }
  }
  return decide({
    id: "docs/facts",
    title: "README.ru.md, WHY anchors and the benchmark page exist and resolve",
    ac: ["AC5", "AC11"],
    fail,
    evidence,
  })
}

/** 18. Release notes name their own limits. */
export function checkReleaseNotes(world: AcceptanceWorld): AcceptanceCheck {
  const path = `docs/releases/${world.version}.md`
  const text = world.files.read(path)
  if (text === undefined) {
    return decide({
      id: "release/notes",
      title: "Release notes exist and name the limits of the release",
      ac: ["AC10", "AC11"],
      fail: [`no release notes at ${path}`],
      evidence: [],
    })
  }
  const fail: string[] = []
  if (!text.trimStart().startsWith("# ")) fail.push(`${path} has no title`)
  if (!text.includes(world.version)) fail.push(`${path} does not name ${world.version}`)
  if (!LIMITS_MARKER.test(text)) fail.push(`${path} names no unchecked, unmeasured or limited zone`)
  return decide({
    id: "release/notes",
    title: "Release notes exist and name the limits of the release",
    ac: ["AC10", "AC11"],
    fail,
    evidence: [path],
  })
}

/** 19. The 1.26.0 substrate is in the tree; 1.27.0 alone is only a scan. */
export function checkSubstrate(world: AcceptanceWorld): AcceptanceCheck {
  const fail = world.substrate
    .filter((module) => !world.files.exists(module.path))
    .map((module) => `${module.feature}: ${module.path} is missing`)
  return decide({
    id: "substrate/modules",
    title: "The 1.26.0 audit substrate modules exist in the tree",
    ac: ["AC13"],
    fail,
    evidence: world.substrate
      .filter((module) => world.files.exists(module.path))
      .map((module) => `${module.feature}: ${module.path}`),
  })
}

/** Every check, in reading order. */
export const ACCEPTANCE_CHECKS = [
  checkDomainCorpus,
  checkMarketDomains,
  checkInfraAdapters,
  checkStackMatrix,
  checkStackLanguages,
  checkUnsupportedStacks,
  checkMobileMatrix,
  checkProjectProfiles,
  checkHarnessProfiles,
  checkNativeGates,
  checkReportPair,
  checkReportArtifacts,
  checkMergeGateArtifact,
  checkEvidenceInvariant,
  checkQualityMetrics,
  checkSuperiorityClaims,
  checkComparativeClaims,
  checkDocsFacts,
  checkReleaseNotes,
  checkSubstrate,
] as const

export function evaluateAcceptance(world: AcceptanceWorld): ReleaseAcceptance {
  const checks = ACCEPTANCE_CHECKS.map((check) => check(world))
  const summary = { pass: 0, fail: 0, unchecked: 0, manual: 0 }
  for (const check of checks) summary[check.status] += 1
  const failures = checks
    .filter((check) => check.status === "fail")
    .map((check) => `${check.id}: ${check.reason ?? "failed without a reason"}`)
  const gaps = checks
    .filter((check) => check.status === "unchecked" || check.status === "manual")
    .map((check) => `${check.id}: ${check.reason ?? "no reason"}`)
  const verdict = summary.fail > 0 ? "rejected" : summary.unchecked + summary.manual > 0 ? "incomplete" : "accepted"
  return { version: world.version, root: world.root, checks, verdict, summary, failures, gaps }
}

export interface AcceptanceOptions {
  root: string
  /** Release version; defaults to the newest `docs/releases/<semver>.md`. */
  version?: string
  /** Test seams: the corpora, the file probe and the detection registry. */
  run?: SemanticCorpusRun
  stackCorpus?: StackCorpusReport
  files?: FileProbe
  detect?: (input: StackDetectionInput) => StackDetectionResult
  reportPair?: ReportPair
  artifacts?: PublishedArtifact
}

/** Build the world from the real modules; no list is restated here. */
export async function createAcceptanceWorld(options: AcceptanceOptions): Promise<AcceptanceWorld> {
  const files = options.files ?? createFileProbe(options.root)
  const run = options.run ?? (await runSemanticCorpus())
  const stackCorpus = options.stackCorpus ?? (await measureStackCorpus())
  const version = options.version ?? latestReleaseVersion(files) ?? "0.0.0"
  return {
    root: options.root,
    version,
    run,
    stackCorpus,
    gate: evaluateReleaseQualityGate({ run, stackCorpus }),
    catalog: STACK_CATALOG,
    auditDomains: AUDIT_DOMAINS,
    requiredDomains: REQUIRED_CORPUS_DOMAINS,
    marketDomains: MARKET_DOMAINS,
    mobileStackIds: [...MOBILE_STACK_IDS],
    harnessProfiles: [...HARNESS_PROFILES],
    infra: INFRA_ADAPTERS.map((adapter) => ({
      id: adapter.id,
      clean: adapter.conformance.clean.length,
      defect: adapter.conformance.defect.length,
    })),
    projectProfile: {
      present: Boolean(PUPPETMASTER_PROFILE),
      implemented: PUPPETMASTER_PROFILE.implemented,
      checks: PUPPETMASTER_PROFILE.checks.length,
    },
    detect: options.detect ?? ((input) => detectStacks(input)),
    reportPair: options.reportPair ?? reportPairFor(options.root, version),
    artifacts: options.artifacts ?? publishedArtifacts(files),
    substrate: AUDIT_SUBSTRATE,
    files,
  }
}

/** The acceptance run: build the world, decide every check. */
export async function runReleaseAcceptance(options: AcceptanceOptions): Promise<ReleaseAcceptance> {
  return evaluateAcceptance(await createAcceptanceWorld(options))
}

export function renderAcceptanceReport(report: ReleaseAcceptance): string {
  const lines = [
    `# NoCowboy ${report.version} — release acceptance`,
    "",
    `Verdict: **${report.verdict}** (${report.summary.pass} pass, ${report.summary.fail} fail, ${report.summary.unchecked} unchecked, ${report.summary.manual} manual)`,
    "",
    "| Check | Status | AC | Reason or evidence |",
    "|---|---|---|---|",
  ]
  for (const check of report.checks) {
    const detail =
      check.status === "pass" ? check.evidence.join("; ") : [check.reason ?? "no reason", ...check.evidence].join("; ")
    lines.push(`| \`${check.id}\` | ${PASS_LABEL[check.status]} | ${check.ac.join(", ")} | ${detail || "-"} |`)
  }
  if (report.failures.length > 0) {
    lines.push("", "## Failures", "")
    for (const failure of report.failures) lines.push(`- ${failure}`)
  }
  if (report.gaps.length > 0) {
    lines.push("", "## Not measured here", "")
    for (const gap of report.gaps) lines.push(`- ${gap}`)
  }
  lines.push("")
  return lines.join("\n")
}

export function toAcceptanceJson(report: ReleaseAcceptance): unknown {
  return {
    version: report.version,
    verdict: report.verdict,
    summary: report.summary,
    checks: report.checks.map((check) => ({
      id: check.id,
      title: check.title,
      ac: [...check.ac],
      status: check.status,
      ...(check.reason ? { reason: check.reason } : {}),
      evidence: [...check.evidence],
    })),
    failures: [...report.failures],
    gaps: [...report.gaps],
  }
}

/** Exit code for the CLI: 0 accepted, 1 rejected, 2 incomplete. */
export function acceptanceExitCode(report: ReleaseAcceptance): number {
  if (report.verdict === "accepted") return 0
  if (report.verdict === "rejected") return 1
  return 2
}
