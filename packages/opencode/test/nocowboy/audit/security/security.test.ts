import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { coreRegistry } from "@/nocowboy/audit/registry"
import { INFRA_RULE_IDS } from "@/nocowboy/audit/infra/rules"
import {
  SECURITY_BLOCKING_CHECKS,
  SECURITY_RULES,
  SECURITY_RULE_DEFINITIONS,
  analyzeSecurityFiles,
  buildSecurityReport,
  categoryForSecurityRule,
  renderSecuritySection,
  runSecurityAudit,
} from "@/nocowboy/audit/rules/security"
import { OWN_SECURITY_RULES } from "@/nocowboy/audit/rules/security/detect"
import { REUSED_CITED_SECURITY_CHECKS, SHARED_BLOCKING_SECURITY_CHECKS } from "@/nocowboy/audit/rules/security/reuse"
import {
  REUSED_SECURITY_RULE_IDS,
  SECURITY_CATEGORIES,
  SECURITY_RULE_IDS,
  SECURITY_MANUAL_CONTROLS,
  SECURITY_UNCHECKED_AREAS,
} from "@/nocowboy/audit/rules/security/types"
import { runAuditWorkflow, renderWorkflowText } from "@/nocowboy/audit/workflow"
import { renderSemanticSecuritySection } from "@/nocowboy/audit/semantic/security"
import { SEMANTIC_PROMPT_SECTIONS, renderSemanticPrompt } from "@/nocowboy/audit/semantic/prompt"
import { buildSemanticSlice } from "@/nocowboy/audit/semantic/slice"
import { SECURITY_BLOCKING_PROOF, SECURITY_CORPUS } from "./corpus"

const repositoryRoot = resolve(import.meta.dir, "../../../../../..")
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-security-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function proofCase(ruleId: string) {
  const caseId = SECURITY_BLOCKING_PROOF[ruleId]
  if (!caseId) throw new Error(`blocking rule ${ruleId} has no clean proof case`)
  const entry = SECURITY_CORPUS.find((candidate) => candidate.id === caseId)
  if (!entry) throw new Error(`blocking rule ${ruleId} names missing corpus case ${caseId}`)
  return entry
}

describe("category catalog", () => {
  test("every non-manual category names checks and corpus cases that exist", () => {
    const caseIds = new Set(SECURITY_CORPUS.map((entry) => entry.id))
    for (const category of SECURITY_CATEGORIES) {
      if (category.manual) {
        expect({ id: category.id, checks: category.checks.length, corpus: category.corpus.length }).toEqual({
          id: category.id,
          checks: 0,
          corpus: 0,
        })
        continue
      }
      expect({ id: category.id, checks: category.checks.length > 0, corpus: category.corpus.length > 0 }).toEqual({
        id: category.id,
        checks: true,
        corpus: true,
      })
      for (const id of category.corpus) expect({ category: category.id, id, known: caseIds.has(id) }).toEqual({ category: category.id, id, known: true })
      for (const caseId of category.corpus) {
        const entry = SECURITY_CORPUS.find((candidate) => candidate.id === caseId)
        expect({ case: caseId, category: entry?.category }).toEqual({ case: caseId, category: category.id })
      }
    }
  })

  test("every check resolves to a domain definition or a registered rule", () => {
    const registry = coreRegistry()
    const definitions = new Set(SECURITY_RULE_DEFINITIONS.map((rule) => rule.id))
    for (const category of SECURITY_CATEGORIES) {
      for (const check of category.checks) {
        const resolved =
          definitions.has(check) ||
          registry.get("any", check) !== undefined ||
          registry.get("infra", check) !== undefined ||
          registry.get("dependency", check) !== undefined ||
          registry.get("typescript", check) !== undefined ||
          registry.get("python", check) !== undefined
        expect({ category: category.id, check, resolved }).toEqual({ category: category.id, check, resolved: true })
        expect(categoryForSecurityRule(check)).toBe(category.id)
      }
    }
  })
})

describe("per-category defect and clean cases", () => {
  for (const category of SECURITY_CATEGORIES) {
    test(`${category.id}: defect cases trip exactly the declared rules; clean cases stay clean`, () => {
      if (category.manual) {
        const scan = analyzeSecurityFiles([{ path: "src/value.ts", source: "export const value = 1\n" }])
        const entry = scan.categories.find((candidate) => candidate.id === category.id)
        expect(entry?.status).toBe("manual")
        expect(entry?.reason).toContain("attestation")
        return
      }
      const cases = SECURITY_CORPUS.filter((entry) => entry.category === category.id)
      const defects = cases.filter((entry) => entry.verdict === "defect")
      const cleans = cases.filter((entry) => entry.verdict === "clean")
      expect({ category: category.id, defects: defects.length > 0, cleans: cleans.length > 0 }).toEqual({
        category: category.id,
        defects: true,
        cleans: true,
      })

      for (const entry of defects) {
        const scan = analyzeSecurityFiles(entry.files)
        const fired = [...new Set(scan.findings.map((finding) => finding.ruleId))].sort()
        expect({ case: entry.id, fired }).toEqual({ case: entry.id, fired: [...(entry.expectedRules ?? [])].sort() })
        const coverage = scan.categories.find((candidate) => candidate.id === category.id)
        expect({ case: entry.id, status: coverage?.status }).toEqual({ case: entry.id, status: "checked" })
        for (const finding of scan.findings) {
          expect({ case: entry.id, rule: finding.ruleId, asvs: finding.message.includes("ASVS ") }).toEqual({
            case: entry.id,
            rule: finding.ruleId,
            asvs: true,
          })
          expect(finding.message.includes("CWE-")).toBe(true)
          expect(finding.evidence.some((line) => line.startsWith("ASVS "))).toBe(true)
          expect(finding.evidence.some((line) => line.startsWith("CWE-"))).toBe(true)
          expect(finding.repro.trim().length).toBeGreaterThan(0)
          expect(["info", "warning", "error", "critical"]).toContain(finding.severity)
        }
      }

      for (const entry of cleans) {
        const scan = analyzeSecurityFiles(entry.files)
        expect({ case: entry.id, findings: scan.findings.map((finding) => `${finding.ruleId} ${finding.path}:${finding.line}`) }).toEqual({
          case: entry.id,
          findings: [],
        })
        const coverage = scan.categories.find((candidate) => candidate.id === category.id)
        expect({ case: entry.id, status: coverage?.status }).toEqual({ case: entry.id, status: "checked" })
      }
    })
  }
})

describe("blocking only with FP=0 evidence", () => {
  test("every blocking rule is silent on its clean proof case", () => {
    for (const ruleId of SECURITY_BLOCKING_CHECKS) {
      const entry = proofCase(ruleId)
      const scan = analyzeSecurityFiles(entry.files, { only: [ruleId] })
      expect({ ruleId, case: entry.id, findings: scan.findings.length }).toEqual({ ruleId, case: entry.id, findings: 0 })
    }
  })

  test("every own blocking-eligible rule declares a proof and is not a shared hard gate", () => {
    const registry = coreRegistry()
    for (const rule of OWN_SECURITY_RULES.filter((candidate) => candidate.blockingEligible === true)) {
      expect({ rule: rule.id, proof: SECURITY_BLOCKING_PROOF[rule.id] !== undefined }).toEqual({ rule: rule.id, proof: true })
      expect(registry.get("any", rule.id)?.blocking).toBeUndefined()
    }
  })

  test("reused blocking checks are held at FP=0 by the shared precision policy", () => {
    const registry = coreRegistry()
    for (const ruleId of SHARED_BLOCKING_SECURITY_CHECKS) {
      const registered = registry.get("typescript", ruleId) ?? registry.get("python", ruleId)
      expect({ ruleId, blocking: registered?.blocking }).toEqual({ ruleId, blocking: true })
    }
  })
})

describe("report section", () => {
  test("renders per-category coverage, explicit unchecked areas and attestation controls", () => {
    const files = SECURITY_CORPUS.filter((entry) => entry.verdict === "defect").flatMap((entry) => entry.files)
    const report = buildSecurityReport(analyzeSecurityFiles(files))
    const text = renderSecuritySection(report).join("\n")
    expect(text).toContain("## Security")
    expect(text).toContain("| category | status | checks | corpus | files | findings | confirmed | gate |")
    expect(text).toContain("| `authentication` | checked |")
    expect(text).toContain("| `threat-model` | manual |")
    expect(text).toContain("Unchecked areas (not auto-checked):")
    expect(text).toContain("`unchecked/dns-rebinding`")
    expect(text).toContain("Attestation required (manual, not auto-checked):")
    expect(text).toContain("`manual/threat-model-signoff`")
    expect(text).toContain("Blocking (clean-corpus FP=0, proven by tests):")
    expect(text).toContain("`security/sql-injection`")
  })

  test("a missing run is stated, never omitted", () => {
    expect(renderSecuritySection(undefined).join("\n")).toContain("Not run")
  })

  test("an empty category is reported empty, never as clean", () => {
    const scan = analyzeSecurityFiles([{ path: "src/value.ts", source: "export const value = 1\n" }])
    const auth = scan.categories.find((category) => category.id === "authentication")
    expect(auth?.status).toBe("empty")
    expect(auth?.findings).toBe(0)
    expect(auth?.reason).toContain("no surface detected")
  })

  test("manual and unchecked lists are always explicit", () => {
    const scan = analyzeSecurityFiles([{ path: "src/value.ts", source: "export const value = 1\n" }])
    expect(scan.manual).toEqual(SECURITY_MANUAL_CONTROLS)
    expect(scan.unchecked.map((entry) => entry.id)).toEqual(SECURITY_UNCHECKED_AREAS.map((area) => area.id))
  })
})

describe("precision", () => {
  test("comments and strings cannot forge a security finding", () => {
    const files = [
      {
        path: "src/notes.ts",
        source: [
          '// createHash("md5") in a comment is not executable',
          'const DOC = "rejectUnauthorized: false"',
          "const DOC2 = 'password: \"changeme\"'",
          'const DOC3 = "fetch(req.query.url)"',
          'const DOC4 = "const role = req.body.role"',
          'const DOC5 = "readFile(req.params.file)"',
        ].join("\n"),
      },
    ]
    const scan = analyzeSecurityFiles(files)
    expect(scan.findings.map((finding) => `${finding.ruleId} ${finding.path}:${finding.line}`)).toEqual([])
  })

  test("a rule-level proof does not make the whole domain look clean", () => {
    const scan = analyzeSecurityFiles([{ path: "src/value.ts", source: "export const value = 1\n" }], {
      only: [REUSED_SECURITY_RULE_IDS.tsUnsafeHtml],
    })
    expect(scan.categories.length).toBe(SECURITY_CATEGORIES.length)
    expect(scan.categories.every((category) => category.status !== "checked" || category.findings === 0)).toBe(true)
  })
})

describe("semantic focus", () => {
  test("the semantic prompt carries the security classes", () => {
    const slice = buildSemanticSlice({
      subsystem: "api",
      language: "typescript",
      files: ["src/api.ts"],
      graph: { nodes: [], edges: [], source: "memory", generatedAt: 0 },
    })
    const prompt = renderSemanticPrompt({
      language: "typescript",
      pack: { language: "typescript", title: "TypeScript", idioms: [] },
      slice,
    })
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.security)
    const section = renderSemanticSecuritySection().join("\n")
    for (const id of [
      "authorization",
      "idor",
      "business-logic",
      "ssrf",
      "deserialization",
      "data-flow",
      "threat-model",
    ]) {
      expect(section).toContain(`\`${id}\``)
      expect(prompt).toContain(`\`${id}\``)
    }
  })
})

describe("registry", () => {
  test("every security rule is in the append-only core catalog and not a shared hard gate", () => {
    const registry = coreRegistry()
    for (const rule of SECURITY_RULES) {
      const registered = registry.get("any", rule.id)
      expect({ rule: rule.id, registered: registered !== undefined }).toEqual({ rule: rule.id, registered: true })
      expect(registry.get("any", rule.id)?.blocking).toBeUndefined()
    }
  })

  test("every devops id named by the category map exists in INFRA_RULE_IDS", () => {
    const known = new Set<string>()
    for (const group of Object.values(INFRA_RULE_IDS)) for (const id of Object.values(group)) known.add(id)
    for (const category of SECURITY_CATEGORIES) {
      for (const check of category.checks) {
        if (!check.startsWith("devops/")) continue
        expect({ check, known: known.has(check) }).toEqual({ check, known: true })
      }
    }
  })

  test("every cited check is already registered by its owning pipeline", () => {
    const registry = coreRegistry()
    for (const entry of REUSED_CITED_SECURITY_CHECKS) {
      const registered =
        registry.get("any", entry.id) ??
        registry.get("infra", entry.id) ??
        registry.get("dependency", entry.id)
      expect({ check: entry.id, registered: registered !== undefined }).toEqual({ check: entry.id, registered: true })
    }
  })
})

describe("workflow integration", () => {
  test("a full run with security enabled exposes the report section", async () => {
    const root = project({
      "src/auth.ts": [
        "export function login(req, users) {",
        "  return users.find((user) => user.email === req.body.email)",
        "}",
        'export function header(res, req) { res.setHeader("X-Tenant", req.query.tenant) }',
      ].join("\n"),
    })
    const workflow = await runAuditWorkflow({
      root,
      mode: "full",
      files: ["src/auth.ts"],
      includeGraph: false,
      includeLanguagePacks: false,
      seenPath: null,
      precision: false,
      security: true,
    })
    expect(workflow.security).toBeDefined()
    expect(workflow.security?.categories.length).toBe(SECURITY_CATEGORIES.length)
    expect(workflow.security?.findings).toBeGreaterThan(0)
    const text = renderWorkflowText(workflow)
    expect(text).toContain("## Security")
    expect(text).toContain("Unchecked areas")
  })
})

describe("repository scope", () => {
  test("documentation is not a deployed control and is not scanned", () => {
    const root = project({
      "docs/roadmap.json": '{"notes":"169.254.169.254 and password: \"admin\""}',
      "src/proxy.ts": "export const value = 1\n",
    })
    const scan = runSecurityAudit(root)
    expect(scan.findings.filter((finding) => finding.ruleId === SECURITY_RULE_IDS.ssrfMetadata)).toEqual([])
    expect(scan.findings.filter((finding) => finding.ruleId === SECURITY_RULE_IDS.defaultCredentials)).toEqual([])
  })
})

describe("runtime", () => {
  test(
    "the full real-tree scan covers code and config surfaces and keeps every own rule free of confirmed false positives",
    () => {
      const started = performance.now()
      const scan = runSecurityAudit(repositoryRoot)
      const elapsed = performance.now() - started
      expect(scan.stats.files).toBeGreaterThan(1500)
      // The config surface (yaml/json/toml/tf/env + workflows) is part of the
      // scan; a code-only file list silently disables four blocking rules.
      expect(scan.stats.configFiles).toBeGreaterThan(0)
      expect(scan.categories.length).toBe(SECURITY_CATEGORIES.length)
      expect(scan.findings.every((finding) => finding.message.includes("ASVS ") && finding.message.includes("CWE-"))).toBe(true)
      // Every own blocking rule must have inspected at least one file.
      for (const rule of OWN_SECURITY_RULES.filter((candidate) => candidate.blockingEligible === true)) {
        expect({ rule: rule.id, evaluated: (scan.evaluated[rule.id] ?? 0) > 0 }).toEqual({ rule: rule.id, evaluated: true })
      }
      // Own rules may fire, but only as hypotheses on this tree; a confirmed own
      // finding would be an unproven gate on real code.
      expect(scan.findings.filter((finding) => finding.ruleId.startsWith("security/") && finding.confidence === "confirmed")).toEqual([])
      // The reused asset detector's root-container finding is a true positive:
      // every reported Dockerfile has no non-root USER.
      for (const finding of scan.findings.filter((entry) => entry.ruleId === REUSED_SECURITY_RULE_IDS.devopsDockerRootUser)) {
        const source = readFileSync(join(repositoryRoot, finding.path), "utf-8")
        expect(source).not.toMatch(/^USER\s+(?!root)\S+/im)
      }
      expect(elapsed).toBeLessThan(30_000)
    },
    120_000,
  )

  test("the config surface includes CI workflow files", () => {
    const root = project({
      ".github/workflows/deploy.yml": [
        "on: push",
        "jobs:",
        "  deploy:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: echo ${{ secrets.DEPLOY_TOKEN }}",
      ].join("\n"),
    })
    const scan = runSecurityAudit(root)
    expect(scan.stats.configFiles).toBeGreaterThan(0)
    expect(scan.evaluated[SECURITY_RULE_IDS.ciSecretEcho]).toBe(1)
    expect(scan.findings.some((finding) => finding.ruleId === SECURITY_RULE_IDS.ciSecretEcho)).toBe(true)
  })
})
