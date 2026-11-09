import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import {
  LEGAL_CATEGORIES,
  LEGAL_DISCLAIMER,
  LEGAL_MANUAL_CONTROLS,
  LEGAL_RULES,
  LEGAL_RULE_IDS,
  analyzeLegalFiles,
  legalRule,
  parseLegalAttestationText,
  parseLegalAttestations,
  renderLegalSection,
  runLegalAudit,
  scanConsentGranularity,
  scanPiiInLogs,
  scanPrivacyPolicyIncomplete,
  scanSubjectDelete,
  type LegalAttestation,
  type LegalCategoryId,
} from "../../../../../src/nocowboy/audit/legal"
import { LEGAL_CODE_HEADING, LEGAL_MANUAL_HEADING, LEGAL_SECTION_HEADING } from "../../../../../src/nocowboy/audit/legal/report"
import { SEMANTIC_LEGAL_CLASSES, renderSemanticLegalSection } from "../../../../../src/nocowboy/audit/legal/semantic"
import { coreRegistry } from "../../../../../src/nocowboy/audit/registry"
import { buildSemanticSlice } from "../../../../../src/nocowboy/audit/semantic/slice"
import { SEMANTIC_PROMPT_SECTIONS, renderSemanticPrompt } from "../../../../../src/nocowboy/audit/semantic/prompt"
import { runAuditWorkflow } from "../../../../../src/nocowboy/audit/workflow"
import { runFull } from "../../../../../src/cli/cmd/audit"
import { LEGAL_CLEAN_CORPUS, LEGAL_CORPUS, LEGAL_DEFECT_CORPUS, type LegalCorpusCase } from "./fixtures"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-legal-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function rulesOf(corpusCase: LegalCorpusCase): string[] {
  return [...new Set(analyzeLegalFiles(corpusCase.files).findings.map((finding) => finding.ruleId))].sort()
}

describe("checklist catalog", () => {
  test("every category has a check or a manual attestation", () => {
    for (const category of LEGAL_CATEGORIES) {
      expect(category.checks.length + category.manual.length).toBeGreaterThan(0)
      expect(category.articles.trim()).not.toBe("")
    }
  })

  test("every category id resolves to a rule or a manual control", () => {
    const ruleIds = new Set(LEGAL_RULES.map((rule) => rule.id))
    const controlIds = new Set(LEGAL_MANUAL_CONTROLS.map((control) => control.id))
    for (const category of LEGAL_CATEGORIES) {
      for (const id of category.checks) expect({ id, known: ruleIds.has(id) }).toEqual({ id, known: true })
      for (const id of category.manual) expect({ id, known: controlIds.has(id) }).toEqual({ id, known: true })
    }
  })

  test("every corpus case referenced by a category exists", () => {
    const ids = new Set(LEGAL_CORPUS.map((corpusCase) => corpusCase.id))
    for (const category of LEGAL_CATEGORIES) {
      expect(category.corpus.length).toBeGreaterThan(0)
      for (const id of category.corpus) expect({ id, known: ids.has(id) }).toEqual({ id, known: true })
    }
  })

  test("a manual control belongs to one category and every category is covered", () => {
    const byId = new Map(LEGAL_MANUAL_CONTROLS.map((control) => [control.id, control]))
    const categories = new Set<LegalCategoryId>(LEGAL_CATEGORIES.map((category) => category.id))
    for (const category of LEGAL_CATEGORIES) {
      for (const id of category.manual) {
        const control = byId.get(id)
        expect({ id, exists: control !== undefined }).toEqual({ id, exists: true })
        expect(control?.category).toBe(category.id)
        expect(categories.has(control?.category ?? "consent")).toBe(true)
      }
    }
  })

  test("every rule has an article, a version and a registry entry", () => {
    const registry = coreRegistry()
    for (const rule of LEGAL_RULES) {
      expect(rule.article).toContain("152-ФЗ")
      expect(rule.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(registry.get("any", rule.id)).toBeDefined()
    }
  })
})

describe("clean corpus", () => {
  test("every clean case produces no legal finding", () => {
    const dirty: string[] = []
    for (const corpusCase of LEGAL_CLEAN_CORPUS) {
      for (const finding of analyzeLegalFiles(corpusCase.files).findings) {
        dirty.push(`${corpusCase.id} ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
      }
    }
    expect(dirty).toEqual([])
  })

  test("a complete policy with no PII surface is not a finding", () => {
    const result = analyzeLegalFiles([
      {
        path: "docs/privacy.md",
        source: "# Privacy Policy\nOperator: OOO X. We process personal data. Contact: a@b.ru. DPO: Ivan.\n",
      },
    ])
    expect(result.findings).toEqual([])
  })
})

describe("defect corpus", () => {
  for (const corpusCase of LEGAL_DEFECT_CORPUS) {
    test(`${corpusCase.id}: exactly the expected rules fire`, () => {
      const expected = [...(corpusCase.expectedRules ?? [])].sort()
      expect(rulesOf(corpusCase)).toEqual(expected)
    })
  }

  test("every defect finding cites the article and carries file:line evidence", () => {
    for (const corpusCase of LEGAL_DEFECT_CORPUS) {
      const result = analyzeLegalFiles(corpusCase.files)
      expect(result.findings.length).toBeGreaterThan(0)
      for (const finding of result.findings) {
        expect(finding.message).toContain(legalRule(finding.ruleId).article)
        expect(finding.message).toMatch(/^\[152-ФЗ/)
        expect(finding.evidence.length).toBeGreaterThan(0)
        expect(finding.evidence[0]).toMatch(new RegExp(`^${finding.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${finding.line} `))
      }
    }
  })

  test("specific defect detectors stay narrow", () => {
    const logs = scanPiiInLogs([
      { path: "src/log.ts", source: 'export function f(): void { console.log("email sent", status) }\n' },
    ])
    expect(logs.findings).toEqual([])

    const granular = scanConsentGranularity([
      { path: "src/form.tsx", source: '<input type="checkbox" checked={a} /> personal data\n<input type="checkbox" checked={b} /> marketing\n' },
    ])
    expect(granular.findings).toEqual([])

    const deleteOnly = scanSubjectDelete([
      { path: "src/routes.ts", source: 'router.get("/me", read)\n' },
    ])
    expect(deleteOnly.findings.map((finding) => finding.ruleId)).toEqual([LEGAL_RULE_IDS.subjectDeleteMissing])

    const incomplete = scanPrivacyPolicyIncomplete([
      { path: "docs/privacy.md", source: "# Privacy Policy\nOperator: OOO X. We process personal data. Contact: a@b.ru. DPO: Ivan.\n" },
    ])
    expect(incomplete.findings).toEqual([])
  })
})

describe("blocking posture", () => {
  test("blocking rules are silent on the clean corpus and fire on the defect corpus", () => {
    const blocking = analyzeLegalFiles([]).blocking
    expect(blocking.length).toBeGreaterThan(0)
    const cleanRules = new Set(LEGAL_CLEAN_CORPUS.flatMap((corpusCase) => rulesOf(corpusCase)))
    const defectRules = new Set(LEGAL_DEFECT_CORPUS.flatMap((corpusCase) => rulesOf(corpusCase)))
    for (const ruleId of blocking) {
      expect({ ruleId, clean: cleanRules.has(ruleId) }).toEqual({ ruleId, clean: false })
      expect({ ruleId, defect: defectRules.has(ruleId) }).toEqual({ ruleId, defect: true })
    }
  })

  test("non-blocking rules are advertised as hypothesis/manual, never as gates", () => {
    const blocking = new Set(analyzeLegalFiles([]).blocking)
    for (const rule of LEGAL_RULES) {
      if (rule.detector === "semantic" || !rule.blockingEligible) {
        expect({ id: rule.id, blocking: blocking.has(rule.id) }).toEqual({ id: rule.id, blocking: false })
      }
    }
  })
})

describe("attestation trust boundary", () => {
  test("a malformed, impossible or future attestation is rejected without throwing", () => {
    const wrongType = {
      controlId: "admin-mfa",
      witness: 42,
      date: "2026-11-01",
      reference: "x",
    } as unknown as LegalAttestation
    const result = analyzeLegalFiles([], {
      attestations: [
        wrongType,
        { controlId: "admin-mfa", witness: "A", date: "2999-01-01", reference: "x" },
        { controlId: "admin-mfa", witness: "A", date: "2026-02-30", reference: "x" },
        { controlId: "admin-mfa", witness: "A", date: "01.11.2026", reference: "x" },
      ],
    })
    expect(result.stats.checkedControls).toBe(0)
    expect(result.rejectedAttestations).toHaveLength(4)
    expect(result.rejectedAttestations.some((entry) => entry.reason.includes("future"))).toBe(true)
    expect(result.rejectedAttestations.some((entry) => entry.reason.includes("calendar"))).toBe(true)
  })

  test("a duplicate attestation counts once and is reported", () => {
    const valid: LegalAttestation = {
      controlId: "dpo-appointment",
      witness: "DPO",
      date: "2026-11-01",
      reference: "order #1",
    }
    const result = analyzeLegalFiles([], { attestations: [valid, { ...valid, reference: "order #2" }] })
    expect(result.stats.checkedControls).toBe(1)
    expect(result.rejectedAttestations).toEqual([
      { controlId: "dpo-appointment", reason: "duplicate attestation; the first one is used" },
    ])
  })

  test("the JSON parser rejects wrong shapes and fields", () => {
    expect(() => parseLegalAttestations({})).toThrow(/array/)
    expect(() => parseLegalAttestations([{ controlId: "x", witness: "a", date: "2026-11-01" }])).toThrow(/reference/)
    expect(() =>
      parseLegalAttestations([{ controlId: "x", witness: 1, date: "2026-11-01", reference: "r" }]),
    ).toThrow(/witness/)
    expect(() =>
      parseLegalAttestations([{ controlId: "x", witness: "a", date: "2999-01-01", reference: "r" }]),
    ).toThrow(/future/)
    expect(() =>
      parseLegalAttestations([{ controlId: "x", witness: "a", date: "2026-02-30", reference: "r" }]),
    ).toThrow(/calendar/)
    expect(() => parseLegalAttestationText("{")).toThrow(/not valid JSON/)
  })

  test("a workflow run applies attestations to the legal result", async () => {
    const root = project({ "src/a.ts": "export const value = 1\n" })
    const workflow = await runAuditWorkflow({
      root,
      mode: "full",
      files: ["src/a.ts"],
      includeGraph: false,
      includeLanguagePacks: false,
      seenPath: null,
      precision: false,
      legal: true,
      legalAttestations: [
        { controlId: "admin-mfa", witness: "DPO", date: "2026-11-01", reference: "order #7" },
      ],
    })
    const control = workflow.legal?.controls.find((entry) => entry.id === "admin-mfa")
    expect(control?.status).toBe("checked")
    expect(workflow.legal?.stats.checkedControls).toBe(1)
  })

  test("the CLI --legal-attestations path reaches the report section", async () => {
    const root = project({
      "packages/opencode/package.json": JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }),
      "legal-attestations.json": JSON.stringify([
        {
          controlId: "dpo-appointment",
          witness: "DPO",
          date: "2026-11-01",
          reference: "order #42",
        },
      ]),
    })
    const output: string[] = []
    const code = await runFull(
      { root, report: true, date: "2026-11-07", legalAttestations: "legal-attestations.json", audit: false },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(0)
    const markdown = readFileSync(join(root, "docs", "audit", "2026-11-07-project-audit.md"), "utf-8")
    expect(markdown).toContain("## Legal (152-ФЗ)")
    expect(markdown).toContain("`dpo-appointment` [checked]")
    expect(markdown).toContain("attestation: DPO / 2026-11-01 / order #42")
  })

  test("the CLI rejects an invalid legal attestation file", async () => {
    const root = project({
      "packages/opencode/package.json": JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }),
      "legal-attestations.json": JSON.stringify([
        { controlId: "dpo-appointment", witness: "DPO", date: "2999-01-01", reference: "x" },
      ]),
    })
    const output: string[] = []
    const code = await runFull(
      { root, report: true, date: "2026-11-07", legalAttestations: "legal-attestations.json", audit: false },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(1)
    expect(output.join("")).toContain("future")
  })
})

describe("manual controls and attestation", () => {
  test("every organisational control is unchecked without an attestation", () => {
    const result = analyzeLegalFiles([])
    expect(result.stats.uncheckedControls).toBe(result.controls.length)
    for (const control of result.controls) {
      expect(control.status).toBe("unchecked")
      expect(control.reason).toContain("no attestation")
    }
    const categories = new Map(result.categories.map((category) => [category.id, category]))
    expect(categories.get("organisational")?.awaiting).toBeGreaterThan(0)
    expect(categories.get("incidents")?.awaiting).toBeGreaterThan(0)
  })

  test("a dated attestation flips exactly that control to checked", () => {
    const result = analyzeLegalFiles([], {
      attestations: [
        {
          controlId: "dpo-appointment",
          witness: "Ivan Petrov, DPO",
          date: "2026-11-01",
          reference: "order #42",
        },
      ],
    })
    const dpo = result.controls.find((control) => control.id === "dpo-appointment")
    expect(dpo?.status).toBe("checked")
    expect(dpo?.attestation?.reference).toBe("order #42")
    expect(result.stats.checkedControls).toBe(1)
    expect(result.stats.uncheckedControls).toBe(result.controls.length - 1)
  })

  test("an incomplete or unknown attestation is rejected, not counted", () => {
    const result = analyzeLegalFiles([], {
      attestations: [
        { controlId: "admin-mfa", witness: "", date: "2026-11-01", reference: "x" },
        { controlId: "admin-mfa", witness: "A", date: "01.11.2026", reference: "x" },
        { controlId: "not-a-control", witness: "A", date: "2026-11-01", reference: "x" },
      ],
    })
    expect(result.stats.checkedControls).toBe(0)
    expect(result.rejectedAttestations.map((entry) => entry.controlId)).toEqual(["admin-mfa", "admin-mfa", "not-a-control"])
    expect(result.controls.find((control) => control.id === "admin-mfa")?.status).toBe("unchecked")
  })
})

describe("report section", () => {
  test("renders the disclaimer, both halves of the split and the article evidence", () => {
    const result = analyzeLegalFiles(LEGAL_DEFECT_CORPUS.find((entry) => entry.id === "legal-consent-defect")!.files)
    const text = renderLegalSection(result).join("\n")
    expect(text).toContain(LEGAL_SECTION_HEADING)
    expect(text).toContain(LEGAL_DISCLAIMER)
    expect(text).toContain(LEGAL_CODE_HEADING)
    expect(text).toContain(LEGAL_MANUAL_HEADING)
    expect(text).toContain("legal/consent-prechecked")
    expect(text).toContain("152-ФЗ ст. 9 ч. 1")
    expect(text).toContain("src/components/ConsentForm.tsx:5")
    expect(text).toContain("[unchecked]")
    expect(text).toContain("dpo-appointment")
    expect(text).toContain("Semantic share: `legal/pii-flow-review`")
  })

  test("a missing run is stated, never omitted", () => {
    const text = renderLegalSection(undefined).join("\n")
    expect(text).toContain(LEGAL_SECTION_HEADING)
    expect(text).toContain("Not run")
  })

  test("an attested control shows the witness, date and reference", () => {
    const result = analyzeLegalFiles([], {
      attestations: [{ controlId: "incident-plan", witness: "DPO", date: "2026-11-01", reference: "plan v2" }],
    })
    const text = renderLegalSection(result).join("\n")
    expect(text).toContain("[checked]")
    expect(text).toContain("attestation: DPO / 2026-11-01 / plan v2")
  })
})

describe("semantic share", () => {
  test("the semantic prompt carries the PII data-flow classes", () => {
    const slice = buildSemanticSlice({
      subsystem: "auth",
      language: "typescript",
      files: ["src/auth/login.ts"],
      graph: { nodes: [], edges: [], source: "memory", generatedAt: 0 },
    })
    const prompt = renderSemanticPrompt({
      language: "typescript",
      pack: { language: "typescript", title: "TypeScript", idioms: [] },
      slice,
    })
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.legal)
    expect(prompt).toContain(renderSemanticLegalSection()[0]!)
    for (const entry of SEMANTIC_LEGAL_CLASSES) expect(prompt).toContain(`\`${entry.id}\``)
  })
})

describe("real-tree precision", () => {
  test("the exact real-tree finding set is pinned (rule id + path)", () => {
    const root = resolve(import.meta.dir, "../../../../../../..")
    const result = runLegalAudit(root)
    const actual = [...new Set(result.findings.map((finding) => `${finding.ruleId} ${finding.path}`))].sort()
    expect(actual).toEqual([
      "legal/privacy-policy-incomplete PRIVACY.md",
      "legal/tls-disabled packages/opencode/src/nocowboy/provider/port.ts",
    ])
    expect(result.findings.filter((finding) => finding.ruleId === LEGAL_RULE_IDS.privacyPolicyMissing)).toEqual([])
    expect(result.findings.some((finding) => finding.path === "docs/roadmap-finished.json")).toBe(false)
  })

  test("blocking rules are silent on this repository (no baseline exception)", () => {
    const root = resolve(import.meta.dir, "../../../../../../..")
    const result = runLegalAudit(root)
    expect(result.stats.files).toBeGreaterThan(0)
    expect(result.findings.some((finding) => finding.path.startsWith(".nocowboy/"))).toBe(false)
    for (const ruleId of result.blocking) {
      const hits = result.findings.filter((finding) => finding.ruleId === ruleId)
      expect({ ruleId, findings: hits.length }).toEqual({ ruleId, findings: 0 })
    }
  })
})

describe("project walk", () => {
  test("runLegalAudit reads documents, not only source extensions", () => {
    const root = project({
      "src/ConsentForm.tsx": `export function ConsentForm() {
  return <label><input type="checkbox" defaultChecked /> I agree to personal data processing</label>
}
`,
      "docs/privacy.md": "# Privacy Policy\nOperator: OOO X. We process personal data. Contact: a@b.ru. DPO: Ivan.\n",
    })
    const result = runLegalAudit(root)
    expect(result.findings.map((finding) => finding.ruleId)).toContain(LEGAL_RULE_IDS.consentPrechecked)
    expect(result.stats.files).toBeGreaterThanOrEqual(2)
  })

  test("a full workflow run exposes the legal section when asked", async () => {
    const root = project({
      "src/log.ts": 'export function f(user: { email: string }): void { console.log(user.email) }\n',
      "docs/privacy.md": "# Privacy Policy\nOperator: OOO X. We process personal data. Contact: a@b.ru. DPO: Ivan.\n",
    })
    const workflow = await runAuditWorkflow({
      root,
      mode: "full",
      files: ["src/log.ts"],
      includeGraph: false,
      includeLanguagePacks: false,
      seenPath: null,
      precision: false,
      legal: true,
    })
    expect(workflow.legal).toBeDefined()
    expect(workflow.legal?.findings.map((finding) => finding.ruleId)).toContain(LEGAL_RULE_IDS.piiInLogs)
  })

  test("an unknown-category control cannot be introduced by the corpus", () => {
    const categoryIds = new Set<string>(LEGAL_CATEGORIES.map((category) => category.id))
    for (const control of LEGAL_MANUAL_CONTROLS) expect(categoryIds.has(control.category)).toBe(true)
  })
})
