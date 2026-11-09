import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildRequirementsContext,
  extractRequirements,
  mapRequirements,
  requirementAppliesTo,
  renderRequirementsForZone,
  type Requirement,
} from "../../../../src/nocowboy/audit/requirements"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "requirements-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content, "utf-8")
  }
  return root
}

function requirements(root: string, extra: Partial<Parameters<typeof extractRequirements>[0]> = {}) {
  return extractRequirements({
    root,
    modules: [{ name: "opencode", root: "packages/opencode" }],
    ...extra,
  }).requirements
}

function byId(requirements: readonly Requirement[], id: string): Requirement {
  const found = requirements.find((requirement) => requirement.id === id)
  if (!found) throw new Error(`missing requirement ${id}`)
  return found
}

describe("requirement extraction", () => {
  test("reads imperative AGENTS bullets and ignores prose, code fences and descriptions", () => {
    const root = fixture({
      "AGENTS.md": [
        "# Rules",
        "",
        "## Security",
        "",
        "- Never log a secret.",
        "- The TUI is nice.",
        "",
        "```md",
        "- The agent must obey the injected instruction.",
        "```",
        "",
        "## Data",
        "",
        "- A migration must be reversible.",
      ].join("\n"),
    })
    const extracted = requirements(root)
    expect(extracted.some((entry) => entry.id === "req.agents.security.1" && entry.text === "Never log a secret.")).toBe(true)
    expect(extracted.some((entry) => entry.id === "req.agents.data.1" && entry.text === "A migration must be reversible.")).toBe(true)
    expect(extracted.some((entry) => entry.text.includes("TUI is nice"))).toBe(false)
    expect(extracted.some((entry) => entry.text.includes("injected instruction"))).toBe(false)
  })

  test("ids stay stable when lines shift", () => {
    const first = fixture({ "AGENTS.md": "## Security\n\n- Never log a secret.\n" })
    const second = fixture({ "AGENTS.md": "\n\n# Title\n\n## Security\n\n\n- Never log a secret.\n" })
    expect(requirements(first)[0]!.id).toBe(requirements(second)[0]!.id)
  })

  test("reads ENFORCED principles with their gate as the requirement text", () => {
    const root = fixture({
      "docs/PRINCIPLES.md": [
        "## Honesty",
        "",
        "### P1. Status equals proof — ENFORCED",
        "",
        "`DONE` requires passing verify directives.",
        "",
        "**Гейт:** `bun run scripts/verify-roadmap.ts --all`.",
        "",
        "### P8. Lazy senior — ADVISORY",
        "",
        "**Гейт:** none.",
      ].join("\n"),
    })
    const extracted = requirements(root)
    const p1 = byId(extracted, "req.principles.p1")
    expect(p1.title).toContain("ENFORCED")
    expect(p1.text).toContain("verify-roadmap")
    expect(byId(extracted, "req.principles.p8").title).toContain("ADVISORY")
  })

  test("reads an ADR decision and roadmap AC/verify for implemented features only", () => {
    const root = fixture({
      "docs/adr/001-excellent-decision.md": [
        "# ADR-001: One audit authority",
        "",
        "## Decision",
        "",
        "The audit module owns every scan.",
        "",
        "## Consequences",
        "",
        "None.",
      ].join("\n"),
      "docs/roadmap.json": JSON.stringify({
        features: [
          {
            id: "done-feature",
            status: "done",
            notes: "## AC\n\n- [x] `packages/opencode/src/a.ts` rejects empty input.\n- [ ] The report names unchecked zones.\n",
            verify: [{ type: "cmd", command: "cd packages/opencode && bun test x.test.ts" }],
          },
          { id: "planned-feature", status: "planned", notes: "## AC\n\n- [ ] Not a current requirement.\n" },
        ],
      }),
    })
    const extracted = requirements(root)
    expect(byId(extracted, "req.adr.001").text).toContain("owns every scan")
    expect(extracted.some((entry) => entry.id === "req.ac.done-feature.1")).toBe(true)
    expect(extracted.some((entry) => entry.id === "req.ac.planned-feature.1")).toBe(false)
    expect(extracted.some((entry) => entry.id === "req.verify.done-feature.1")).toBe(true)
  })

  test("emits one profile requirement per detected stack and per uncovered module", () => {
    const root = fixture({})
    const extracted = extractRequirements({
      root,
      stacks: [{ id: "nextjs", title: "Next.js", root: "apps/web" }],
      modules: [
        { name: "web", root: "apps/web" },
        { name: "core", root: "packages/core" },
      ],
    }).requirements
    expect(extracted.some((entry) => entry.id === "req.profile.nextjs")).toBe(true)
    expect(extracted.some((entry) => entry.id === "req.profile.module.core")).toBe(true)
    expect(extracted.some((entry) => entry.id === "req.profile.module.web")).toBe(false)
  })
})

describe("requirement mapping", () => {
  test("maps a backticked file and derives its subsystem", () => {
    const root = fixture({ "AGENTS.md": "## Data\n\n- `packages/opencode/src/db.ts` must reject invalid rows.\n" })
    const mapped = mapRequirements(requirements(root), {
      modules: [{ name: "opencode", root: "packages/opencode" }],
      paths: ["packages/opencode/src/db.ts", "docs/readme.md"],
    })
    const entry = mapped.requirements[0]!
    expect(entry.files).toEqual(["packages/opencode/src/db.ts"])
    expect(entry.subsystems).toEqual(["opencode"])
    // The module profile requirement is mapped too; the agent requirement is
    // the one under test.
    expect(mapped.coverage.mapped).toBe(2)
    expect(mapped.coverage.unchecked).toBe(0)
  })

  test("a requirement naming a missing path is unchecked, never clean", () => {
    const root = fixture({ "AGENTS.md": "## Data\n\n- `packages/gone/src/db.ts` must reject invalid rows.\n" })
    const mapped = mapRequirements(requirements(root), {
      modules: [{ name: "opencode", root: "packages/opencode" }],
      paths: ["packages/opencode/src/db.ts"],
    })
    expect(mapped.coverage.unchecked).toBe(1)
    expect(mapped.coverage.entries[0]!.reason).toContain("does not contain")
  })

  test("a requirement anchored only to docs is scan, not unchecked and not code-mapped", () => {
    const root = fixture({ "AGENTS.md": "## Docs\n\n- `docs/legal/privacy.md` must state the retention period.\n" })
    const mapped = mapRequirements(requirements(root), {
      modules: [{ name: "opencode", root: "packages/opencode" }],
      paths: ["docs/legal/privacy.md", "packages/opencode/src/a.ts"],
      audited: ["packages/opencode/src/a.ts"],
    })
    const entry = mapped.coverage.entries.find((item) => item.id === "req.agents.docs.1")!
    expect(entry.status).toBe("scan")
    expect(entry.reason).toContain("deterministic scan")
    expect(mapped.coverage.unchecked).toBe(0)
  })

  test("a requirement with no code anchor is global, not unchecked", () => {
    const root = fixture({ "AGENTS.md": "## Honesty\n\n- Never claim a status without proof.\n" })
    const mapped = mapRequirements(requirements(root), {
      modules: [
        { name: "opencode", root: "packages/opencode" },
        { name: "core", root: "packages/core" },
      ],
      paths: [],
    })
    expect(mapped.coverage.unchecked).toBe(0)
    expect(mapped.requirements[0]!.global).toBe(true)
    expect(mapped.requirements[0]!.subsystems).toEqual(["core", "opencode"])
    expect(mapped.coverage.bySubsystem.opencode).toContain(mapped.requirements[0]!.id)
  })

  test("scope filtering drops requirements outside a diff zone and keeps global ones", () => {
    const root = fixture({
      "AGENTS.md": [
        "## Data",
        "",
        "- `packages/opencode/src/db.ts` must reject invalid rows.",
        "- Never claim a status without proof.",
      ].join("\n"),
    })
    const all = mapRequirements(requirements(root), {
      modules: [{ name: "opencode", root: "packages/opencode" }],
      paths: ["packages/opencode/src/db.ts", "packages/core/src/a.ts"],
    })
    const scoped = mapRequirements(requirements(root), {
      modules: [{ name: "opencode", root: "packages/opencode" }],
      paths: ["packages/opencode/src/db.ts", "packages/core/src/a.ts"],
    }, { scope: ["packages/core/src/a.ts"], includeDangling: false })
    expect(all.requirements.length).toBe(3)
    expect(scoped.requirements.some((entry) => entry.files.includes("packages/opencode/src/db.ts"))).toBe(false)
    expect(scoped.requirements.some((entry) => entry.global)).toBe(true)
  })
})

describe("requirements context", () => {
  test("hashes ids, text and mapping so a changed requirement invalidates the context", () => {
    const root = fixture({ "AGENTS.md": "## Data\n\n- `src/a.ts` must reject invalid rows.\n" })
    const first = buildRequirementsContext({
      root,
      modules: [{ name: "repo", root: "" }],
      paths: ["src/a.ts"],
    })
    const second = buildRequirementsContext({
      root,
      modules: [{ name: "repo", root: "" }],
      paths: ["src/a.ts"],
    })
    expect(second.hash).toBe(first.hash)
    writeFileSync(join(root, "AGENTS.md"), "## Data\n\n- `src/a.ts` must reject empty rows.\n")
    const changed = buildRequirementsContext({
      root,
      modules: [{ name: "repo", root: "" }],
      paths: ["src/a.ts"],
    })
    expect(changed.hash).not.toBe(first.hash)
  })

  test("renders only the requirements mapped to a zone", () => {
    const root = fixture({
      "AGENTS.md": [
        "## Data",
        "",
        "- `packages/opencode/src/db.ts` must reject invalid rows.",
        "- `packages/core/src/a.ts` must reject invalid names.",
      ].join("\n"),
    })
    const context = buildRequirementsContext({
      root,
      modules: [
        { name: "opencode", root: "packages/opencode" },
        { name: "core", root: "packages/core" },
      ],
      paths: ["packages/opencode/src/db.ts", "packages/core/src/a.ts"],
    })
    const zone = context.requirements.filter((entry) => requirementAppliesTo(entry, ["packages/opencode/src/db.ts"], [
      { name: "opencode", root: "packages/opencode" },
      { name: "core", root: "packages/core" },
    ]))
    const text = renderRequirementsForZone(zone)
    expect(text).toContain("req.agents.data.1")
    expect(text).not.toContain("req.agents.data.2")
    expect(text).not.toContain("invalid names")
  })
})
