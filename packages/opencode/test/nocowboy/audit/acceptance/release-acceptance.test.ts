/**
 * The release acceptance is a check, so its own tests must be able to break it.
 *
 * One real-tree case pins the verdict; every other case breaks exactly one
 * input of the world the acceptance reads and expects the matching check to
 * fail or to become unchecked. A check that cannot fail is not a check.
 */

import { beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  createAcceptanceWorld,
  evaluateAcceptance,
  renderAcceptanceReport,
  toAcceptanceJson,
  type AcceptanceWorld,
  type FileProbe,
  type ReleaseAcceptance,
} from "@/nocowboy/audit/acceptance"
import type { StackDetectionResult } from "@/nocowboy/audit/stacks/types"

function repoRoot(): string {
  let current = import.meta.dir
  while (!existsSync(join(current, "docs", "roadmap.json"))) {
    const parent = dirname(current)
    if (parent === current) throw new Error("repository root not found")
    current = parent
  }
  return current
}

function fakeProbe(files: Record<string, string>): FileProbe {
  const paths = new Set(Object.keys(files))
  return {
    exists: (path) => paths.has(path),
    read: (path) => files[path],
    list: (dir) =>
      Object.keys(files)
        .filter((path) => path.startsWith(`${dir}${String.fromCharCode(47)}`))
        .map((path) => path.slice(dir.length + 1))
        .filter((name) => !name.includes(String.fromCharCode(47)))
        .sort(),
  }
}

let base: AcceptanceWorld
let realTree: ReleaseAcceptance

beforeAll(async () => {
  base = await createAcceptanceWorld({ root: repoRoot() })
  realTree = evaluateAcceptance(base)
})

function statusOf(report: ReleaseAcceptance, id: string) {
  const check = report.checks.find((candidate) => candidate.id === id)
  if (!check) throw new Error(`no check ${id}`)
  return check
}

function broken(overrides: Partial<AcceptanceWorld>): ReleaseAcceptance {
  return evaluateAcceptance({ ...base, ...overrides })
}

function uncheckedRow(world: AcceptanceWorld, target: string) {
  return world.gate.domains.map((row) =>
    row.target === target ? { ...row, status: "unchecked" as const, reason: "injected: no corpus case" } : row,
  )
}

describe("release acceptance on the real tree", () => {
  test("no check fails and the verdict follows the unchecked items", () => {
    expect(realTree.failures).toEqual([])
    expect(realTree.verdict).not.toBe("rejected")
    expect(realTree.version).toBe("1.27.0")
    expect(realTree.summary.pass).toBeGreaterThanOrEqual(15)
  })

  test("every non-pass check carries a reason and every pass carries evidence", () => {
    for (const check of realTree.checks) {
      if (check.status === "pass") expect(check.evidence.length).toBeGreaterThan(0)
      else expect((check.reason ?? "").length).toBeGreaterThan(0)
    }
    expect(realTree.verdict).toBe(realTree.gaps.length > 0 ? "incomplete" : "accepted")
  })

  test("the mandatory acceptance items pass on this tree", () => {
    for (const id of [
      "domains/corpus",
      "domains/market",
      "domains/infra",
      "stacks/matrix",
      "stacks/languages",
      "stacks/unsupported",
      "mobile/matrix",
      "profiles/project",
      "profiles/harness",
      "reports/pair",
      "merge-gate/no-artifact",
      "evidence/invariant",
      "quality/attached",
      "claims/superiority",
      "docs/facts",
      "release/notes",
      "substrate/modules",
    ]) {
      expect(statusOf(realTree, id).status).toBe("pass")
    }
  })

  test("the report renders a table and serialises every verdict", () => {
    const text = renderAcceptanceReport(realTree)
    expect(text).toContain("release acceptance")
    expect(text).toContain("domains/corpus")
    const json = toAcceptanceJson(realTree) as { checks: Array<{ id: string; status: string }>; verdict: string }
    expect(json.checks.length).toBe(realTree.checks.length)
    expect(json.verdict).toBe(realTree.verdict)
  })
})

describe("each check can fail", () => {
  test("domains/corpus fails when a routing domain has no required row", () => {
    const report = broken({ auditDomains: [...base.auditDomains, "ghost-domain"] })
    expect(statusOf(report, "domains/corpus").status).toBe("fail")
  })

  test("domains/corpus is unchecked, not clean, when a domain corpus is missing", () => {
    const report = broken({ gate: { ...base.gate, domains: uncheckedRow(base, "legal") } })
    const check = statusOf(report, "domains/corpus")
    expect(check.status).toBe("unchecked")
    expect(check.reason).toContain("legal")
  })

  test("domains/market fails when a market domain declares no corpus target", () => {
    const report = broken({ marketDomains: ["ui-ux", "unknown-market"] })
    expect(statusOf(report, "domains/market").status).toBe("fail")
  })

  test("domains/market is unchecked when the corpus row is not measured", () => {
    const report = broken({ gate: { ...base.gate, domains: uncheckedRow(base, "api-db") } })
    expect(statusOf(report, "domains/market").status).toBe("unchecked")
  })

  test("domains/infra fails when an adapter has no bad corpus", () => {
    const report = broken({
      infra: base.infra.map((adapter) => (adapter.id === "nginx" ? { ...adapter, defect: 0 } : adapter)),
    })
    expect(statusOf(report, "domains/infra").status).toBe("fail")
  })

  test("stacks/matrix fails when a pack module cannot load", () => {
    const report = broken({ stackCorpus: { ...base.stackCorpus, missing: ["ghost-pack"] } })
    expect(statusOf(report, "stacks/matrix").status).toBe("fail")
  })

  test("stacks/matrix fails when an implemented pack has no detection data", () => {
    const catalog = base.catalog.map((entry) =>
      entry.id === "nextjs"
        ? { ...entry, detection: { dependencies: [], configFiles: [], conventions: [] } }
        : entry,
    )
    expect(statusOf(broken({ catalog }), "stacks/matrix").status).toBe("fail")
  })

  test("stacks/languages fails when a named framework is absent from the catalogue", () => {
    const catalog = base.catalog.filter((entry) => entry.id !== "laravel")
    expect(statusOf(broken({ catalog }), "stacks/languages").status).toBe("fail")
  })

  test("stacks/unsupported fails when a declared framework is not reported unsupported", () => {
    const silence = (): StackDetectionResult => ({ stacks: [], unsupported: [], packages: 0 })
    expect(statusOf(broken({ detect: silence }), "stacks/unsupported").status).toBe("fail")
  })

  test("stacks/unsupported fails when a declared framework is counted as measured", () => {
    const ghost = { ...base.gate.domains[0], kind: "stack" as const, target: "django" }
    const report = broken({ gate: { ...base.gate, packs: [...base.gate.packs, ghost] } })
    expect(statusOf(report, "stacks/unsupported").status).toBe("fail")
  })

  test("mobile/matrix fails when a mobile pack is not detected", () => {
    const silence = (): StackDetectionResult => ({ stacks: [], unsupported: [], packages: 0 })
    expect(statusOf(broken({ detect: silence }), "mobile/matrix").status).toBe("fail")
  })

  test("mobile/matrix is unchecked when the mobile profile corpus is missing", () => {
    const profiles = base.gate.profiles.map((row) =>
      row.target === "profile:mobile" ? { ...row, status: "unchecked" as const, reason: "injected" } : row,
    )
    expect(statusOf(broken({ gate: { ...base.gate, profiles } }), "mobile/matrix").status).toBe("unchecked")
  })
})

describe("each check can fail, part two", () => {
  test("profiles/project fails when the PuppetMaster profile is a scaffold", () => {
    const report = broken({ projectProfile: { present: true, implemented: false, checks: 3 } })
    expect(statusOf(report, "profiles/project").status).toBe("fail")
  })

  test("profiles/project is unchecked when no artifact proves the self-audit ran", () => {
    const report = broken({ artifacts: { ...base.artifacts, sidecar: undefined } })
    expect(statusOf(report, "profiles/project").status).toBe("unchecked")
  })

  test("profiles/harness fails when the self-audit checked no artifact", () => {
    const sidecar = base.artifacts.sidecar
    expect(sidecar).toBeDefined()
    const report = broken({
      artifacts: {
        ...base.artifacts,
        sidecar: { ...sidecar!, harness: { detected: true, checkedArtifacts: 0 } },
      },
    })
    expect(statusOf(report, "profiles/harness").status).toBe("fail")
  })

  test("native/gates fails when a native gate failed", () => {
    const gates = [{ ...base.gate.gates[0], failed: 1, run: 1, notRun: 6 }]
    expect(statusOf(broken({ gate: { ...base.gate, gates } }), "native/gates").status).toBe("fail")
  })

  test("native/gates is unchecked, never pass, when gates did not run", () => {
    const gates = [{ ...base.gate.gates[0], failed: 0, run: 0, notRun: 7 }]
    expect(statusOf(broken({ gate: { ...base.gate, gates } }), "native/gates").status).toBe("unchecked")
  })

  test("reports/pair fails when both report kinds share one path", () => {
    const report = broken({ reportPair: { ...base.reportPair, completion: base.reportPair.project } })
    expect(statusOf(report, "reports/pair").status).toBe("fail")
  })

  test("reports/pair fails when the two kinds render the same title", () => {
    const report = broken({ reportPair: { ...base.reportPair, completionTitle: base.reportPair.projectTitle } })
    expect(statusOf(report, "reports/pair").status).toBe("fail")
  })

  test("reports/artifacts fails when no project artifact was published", () => {
    const report = broken({ artifacts: { ...base.artifacts, project: [] } })
    expect(statusOf(report, "reports/artifacts").status).toBe("fail")
  })

  test("reports/artifacts is unchecked when only the completion artifact is missing", () => {
    const report = broken({ artifacts: { ...base.artifacts, completion: [] } })
    expect(statusOf(report, "reports/artifacts").status).toBe("unchecked")
  })

  test("reports/artifacts passes when both artifacts exist", () => {
    const report = broken({
      artifacts: {
        ...base.artifacts,
        completion: ["docs/audit/2026-11-11-completion-audit.md"],
      },
    })
    expect(statusOf(report, "reports/artifacts").status).toBe("pass")
  })

  test("merge-gate/no-artifact fails when the gate writes a report", () => {
    const source = "export const write = () => writeFileSync('docs/audit/x.md', '')"
    const files = fakeProbe({ "packages/opencode/src/nocowboy/audit/merge-gate.ts": source })
    expect(statusOf(broken({ files }), "merge-gate/no-artifact").status).toBe("fail")
  })

  test("evidence/invariant fails when a confirmed finding has neither evidence nor repro", () => {
    const sidecar = base.artifacts.sidecar
    expect(sidecar).toBeDefined()
    const confirmed = [
      {
        id: "af_x",
        ruleId: "test/rule",
        path: "src/a.ts",
        line: 1,
        confidence: "confirmed",
        evidence: [],
        repro: "",
      },
    ]
    const report = broken({ artifacts: { ...base.artifacts, sidecar: { ...sidecar!, confirmed } } })
    expect(statusOf(report, "evidence/invariant").status).toBe("fail")
  })

  test("evidence/invariant fails when a confirmed entry is not a finding", () => {
    const sidecar = base.artifacts.sidecar
    expect(sidecar).toBeDefined()
    const report = broken({ artifacts: { ...base.artifacts, sidecar: { ...sidecar!, confirmed: [42] } } })
    expect(statusOf(report, "evidence/invariant").status).toBe("fail")
  })

  test("quality/attached fails when the artifact metrics disagree with the tree", () => {
    const sidecar = base.artifacts.sidecar
    expect(sidecar).toBeDefined()
    const metrics = { ...(sidecar!.metrics ?? { precision: 0, recall: 0, fpsr: 0, der: 0, adr: 0 }), fpsr: 0.9 }
    const report = broken({ artifacts: { ...base.artifacts, sidecar: { ...sidecar!, metrics } } })
    expect(statusOf(report, "quality/attached").status).toBe("fail")
  })

  test("quality/attached is unchecked when the corpus produced no metric", () => {
    const overall = { ...base.gate.overall, metrics: null }
    expect(statusOf(broken({ gate: { ...base.gate, overall } }), "quality/attached").status).toBe("unchecked")
  })

  test("claims/superiority fails on an unproven superlative", () => {
    const files = fakeProbe({ "README.md": "NoCowboy — лучший харнесс на рынке" })
    expect(statusOf(broken({ files }), "claims/superiority").status).toBe("fail")
  })

  test("docs/facts fails when README.ru.md is missing", () => {
    const files = fakeProbe({ "README.md": 'img src="logo/logo.svg"' })
    expect(statusOf(broken({ files }), "docs/facts").status).toBe("fail")
  })

  test("docs/facts fails when a WHY code anchor does not resolve", () => {
    const files = fakeProbe({
      "README.md": 'img src="logo/logo.svg"',
      "README.ru.md": "ru",
      "logo/logo.svg": "<svg/>",
      "package.json": JSON.stringify({ scripts: { "docs:check": "bun run scripts/generate-docs.ts --check" } }),
      "docs/WHY_NOCOWBOY.md": "Anchor `packages/opencode/src/missing.ts` is not there.",
    })
    const check = statusOf(broken({ files }), "docs/facts")
    expect(check.status).toBe("fail")
    expect(check.reason).toContain("packages/opencode/src/missing.ts")
  })

  test("release/notes fails when the notes do not name the release limits", () => {
    const files = fakeProbe({ "docs/releases/1.27.0.md": "# NoCowboy 1.27.0 — release notes\n\nEverything works." })
    expect(statusOf(broken({ files }), "release/notes").status).toBe("fail")
  })

  test("substrate/modules fails when a 1.26.0 module is absent", () => {
    const substrate = [...base.substrate, { feature: "audit-ghost", path: "packages/opencode/src/ghost.ts" }]
    expect(statusOf(broken({ substrate }), "substrate/modules").status).toBe("fail")
  })
})

describe("comparative claims", () => {
  // The release notes used to call the requirement-mapping layer
  // "Codex-level" while every model-backed benchmark cell is unmeasured; the
  // label was removed rather than the rule relaxed. This test pins that state:
  // if a release-facing document reintroduces the comparison, it fails here and
  // the check itself reports `unchecked` (see the fixture below).
  test("no release-facing document makes a comparative claim in this tree", () => {
    const check = statusOf(realTree, "claims/codex-level")
    expect(check.status).toBe("pass")
    expect(check.evidence.join(" ")).toContain("no comparative label")
  })

  test("the label is unchecked when the benchmark declares every cell unmeasured", () => {
    const files = fakeProbe({
      "README.md": "README",
      "README.ru.md": "README",
      "docs/releases/1.27.0.md": "# NoCowboy 1.27.0 — release notes\n\nCodex-level layer.",
      "docs/WHY_NOCOWBOY.md": "[benchmark](analysis/harness-benchmark-2026-11-09.md)",
      "docs/analysis/harness-benchmark-2026-11-09.md": "Codex and Claude: not measured — no account",
    })
    expect(statusOf(broken({ files }), "claims/codex-level").status).toBe("unchecked")
  })

  test("the label passes only when a measured comparison is published", () => {
    const files = fakeProbe({
      "README.md": "README",
      "README.ru.md": "README",
      "docs/releases/1.27.0.md": "# NoCowboy 1.27.0 — release notes\n\nCodex-level layer.",
      "docs/WHY_NOCOWBOY.md": "[benchmark](analysis/harness-benchmark-2026-11-09.md)",
      "docs/analysis/harness-benchmark-2026-11-09.md": "Codex 12 tasks, NoCowboy 14 tasks (measured)",
    })
    expect(statusOf(broken({ files }), "claims/codex-level").status).toBe("pass")
  })
})
