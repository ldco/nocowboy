import { describe, expect, test } from "bun:test"
import {
  buildProjectProfile,
  routeAudit,
  cellId,
  renderRoutingMatrix,
  type ProjectProfile,
} from "../../../../src/nocowboy/audit/routing"
import type { DetectedStack } from "../../../../src/nocowboy/audit/stacks/types"

function stack(overrides: Partial<DetectedStack> = {}): DetectedStack {
  return {
    id: "sveltekit",
    title: "SvelteKit",
    language: "typescript",
    frameworks: ["svelte", "sveltekit"],
    priority: "P0",
    kind: "framework",
    packageRoot: "apps/web",
    evidence: ["package.json declares @sveltejs/kit"],
    ...overrides,
  }
}

const PATHS = [
  "apps/web/package.json",
  "apps/web/src/lib/components/Button.svelte",
  "apps/web/src/lib/server/db.ts",
  "apps/web/src/routes/api/users/+server.ts",
  "packages/core/package.json",
  "packages/core/src/index.ts",
  ".github/workflows/ci.yml",
  "Dockerfile",
  "docs/legal/privacy.md",
]

function profile(): ProjectProfile {
  return buildProjectProfile({
    paths: PATHS,
    stacks: [
      stack(),
      stack({ id: "bun", title: "Bun", kind: "runtime", frameworks: ["bun"], packageRoot: "packages/core" }),
    ],
    manifests: [
      { path: "apps/web/package.json", source: JSON.stringify({ name: "@app/web", dependencies: { "@sveltejs/kit": "2" } }) },
      { path: "packages/core/package.json", source: JSON.stringify({ name: "@app/core" }) },
    ],
  })
}

describe("ProjectProfile", () => {
  test("detects modules, stacks, frameworks, languages and infra from evidence", () => {
    const result = profile()
    expect(result.modules.map((module) => module.name)).toEqual(["root", "@app/web", "@app/core"])
    expect(result.stacks.map((entry) => entry.id).sort()).toEqual(["bun", "sveltekit"])
    expect(result.frameworks).toEqual(["bun", "svelte", "sveltekit"])
    expect(result.languages).toContain("typescript")
    expect(result.infra.map((entry) => entry.id).sort()).toEqual(["ci", "docker"])
    expect(result.infra.find((entry) => entry.id === "docker")!.files).toEqual(["Dockerfile"])
    expect(result.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  test("profile hash is stable and changes when detection changes", () => {
    expect(profile().hash).toBe(profile().hash)
    const changed = buildProjectProfile({ paths: PATHS, stacks: [stack({ id: "nextjs" })] })
    expect(changed.hash).not.toBe(profile().hash)
  })
})

describe("routing matrix", () => {
  test("routes a UI file to UI domains and not to API/legal domains", () => {
    const cells = routeAudit(profile(), ["apps/web/src/lib/components/Button.svelte"])
    const domains = [...new Set(cells.map((cell) => cell.domain))]
    expect(domains).toContain("ui-ux")
    expect(domains).toContain("a11y")
    expect(domains).toContain("design")
    expect(domains).toContain("code-quality")
    expect(domains).not.toContain("api-db")
    expect(domains).not.toContain("legal")
    expect(new Set(cells.map((cell) => cell.stack))).toEqual(new Set(["sveltekit"]))
  })

  test("routes a server file to security/API domains and not to UI domains", () => {
    const cells = routeAudit(profile(), ["apps/web/src/lib/server/db.ts"])
    const domains = [...new Set(cells.map((cell) => cell.domain))]
    expect(domains).toContain("security")
    expect(domains).toContain("api-db")
    expect(domains).not.toContain("ui-ux")
    expect(domains).not.toContain("a11y")
  })

  test("routes CI and Docker to devops, and a legal doc to the legal domain", () => {
    const infra = routeAudit(profile(), [".github/workflows/ci.yml", "Dockerfile"])
    expect(new Set(infra.map((cell) => cell.domain))).toContain("devops")
    const legal = routeAudit(profile(), ["docs/legal/privacy.md"])
    expect(new Set(legal.map((cell) => cell.domain))).toContain("legal")
  })

  test("a diff scope produces only the changed cells", () => {
    const all = routeAudit(profile(), PATHS)
    const diff = routeAudit(profile(), ["packages/core/src/index.ts"])
    expect(diff.length).toBeGreaterThan(0)
    expect(diff.length).toBeLessThan(all.length)
    expect(diff.every((cell) => cell.module === "@app/core")).toBe(true)
  })

  test("one cell groups many files; there is no cell per file", () => {
    const files = ["apps/web/src/lib/components/A.svelte", "apps/web/src/lib/components/B.svelte"]
    const cells = routeAudit(profile(), files)
    const ui = cells.filter((cell) => cell.domain === "ui-ux" && cell.stack === "sveltekit")
    expect(ui).toHaveLength(1)
    expect(ui[0]!.paths).toEqual(files)
  })

  test("maxCells caps the matrix and the render names each cell", () => {
    const capped = routeAudit(profile(), PATHS, { maxCells: 2 })
    expect(capped).toHaveLength(2)
    const text = renderRoutingMatrix(capped, { checked: [cellId(capped[0]!)] })
    expect(text).toContain("2 cell(s)")
    expect(text).toContain("checked")
    expect(text).toContain("unchecked")
  })

  test("module and domain filters narrow the matrix", () => {
    const cells = routeAudit(profile(), PATHS, { module: "@app/web", domain: "security" })
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.every((cell) => cell.module === "@app/web" && cell.domain === "security")).toBe(true)
  })
})
