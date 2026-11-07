import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import {
  BOUNDARY_ALLOWLIST_PATH,
  BOUNDARY_BASELINE_PATH,
  BOUNDARY_RULES,
  BOUNDARY_RULE_ID,
  BoundaryAllowlistError,
  compareBoundaryBaseline,
  loadBoundaryAllowlist,
  inventoryBoundaries,
  loadBoundaryBaseline,
  parseBoundaryAllowlist,
  scanBoundaryFiles,
  scanBoundaryProject,
  type BoundaryAllowlistEntry,
} from "../../../../src/nocowboy/audit/rules/boundary"
import { analyzeBoundaryFile } from "../../../../src/nocowboy/audit/languages/boundary"

const FIXTURES = join(import.meta.dir, "fixtures")
const ROOT = resolve(import.meta.dir, "../../../../../..")
const FIXTURE_ROOT = "packages/opencode/src/fixture"

function sourceOf(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf-8")
}

function fixturePath(name: string): string {
  return `${FIXTURE_ROOT}/${name}`
}

function scan(name: string, options: { allowlist?: readonly BoundaryAllowlistEntry[] } = {}) {
  return scanBoundaryFiles([{ path: fixturePath(name), source: sourceOf(name) }], options)
}

function makeProject(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "boundary-project-"))
  for (const [path, source] of Object.entries(files)) {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, source, "utf-8")
  }
  return root
}

describe("unvalidated boundaries yield critical file:line findings", () => {
  const cases: Array<{ file: string; kind: "http" | "ipc" | "tool" | "mcp" }> = [
    { file: "http-unvalidated.ts", kind: "http" },
    { file: "http-api-unvalidated.ts", kind: "http" },
    { file: "ipc-unvalidated.ts", kind: "ipc" },
    { file: "tool-unvalidated.ts", kind: "tool" },
    { file: "mcp-unvalidated.ts", kind: "mcp" },
  ]

  for (const entry of cases) {
    test(`${entry.kind} fixture: ${entry.file}`, () => {
      const result = scan(entry.file)
      expect(result.findings).toHaveLength(1)
      const finding = result.findings[0]!
      expect(finding.ruleId).toBe(BOUNDARY_RULE_ID)
      expect(finding.severity).toBe("critical")
      expect(finding.confidence).toBe("confirmed")
      expect(finding.detector).toBe("deterministic")
      expect(finding.path).toBe(fixturePath(entry.file))
      expect(finding.line).toBeGreaterThanOrEqual(1)
      expect(finding.evidence[0]).toContain(`${finding.path}:${finding.line}`)
      expect(result.sites).toHaveLength(1)
      expect(result.sites[0]!.kind).toBe(entry.kind)
      expect(result.sites[0]!.validated).toBe(false)
    })
  }
})

describe("TypeScript zod and Python pydantic are symmetric", () => {
  test("both unvalidated fixtures produce one finding of the same rule and severity", () => {
    const ts = scan("http-unvalidated.ts")
    const py = scan("python-unvalidated.py")
    expect(ts.findings).toHaveLength(1)
    expect(py.findings).toHaveLength(1)
    expect(ts.findings[0]!.ruleId).toBe(py.findings[0]!.ruleId)
    expect(ts.findings[0]!.severity).toBe(py.findings[0]!.severity)
    expect(ts.findings[0]!.severity).toBe("critical")
    expect(ts.sites[0]!.framework).toBe("express-like")
    expect(py.sites[0]!.framework).toBe("fastapi")
  })

  test("an imported PascalCase pydantic model is validated", () => {
    const result = scan("python-imported-model.py")
    expect(result.findings).toHaveLength(0)
    expect(result.sites[0]!.validated).toBe(true)
    expect(result.sites[0]!.schema).toBe("UserCreate")
  })

  test("a dict body remains a finding", () => {
    const result = scan("python-dict.py")
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]!.severity).toBe("critical")
    expect(result.sites[0]!.validated).toBe(false)
  })

  test("an annotated scalar route parameter is validated", () => {
    const result = scan("python-primitive.py")
    expect(result.findings).toHaveLength(0)
    expect(result.sites[0]!.validated).toBe(true)
    expect(result.sites[0]!.schema).toBeUndefined()
  })

  test("all FastAPI scalar and pseudo-scalar annotations are validated", () => {
    const result = scan("python-scalars.py")
    expect(result.findings).toHaveLength(0)
    expect(result.sites[0]!.validated).toBe(true)
  })

  test("an unannotated route parameter remains a finding", () => {
    const result = scan("python-unannotated.py")
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]!.severity).toBe("critical")
    expect(result.sites[0]!.validated).toBe(false)
    expect(result.sites[0]!.input).toBe("request parameters")
  })

  test("both validated fixtures are clean and name the schema", () => {
    const ts = scan("http-validated.ts")
    const py = scan("python-validated.py")
    expect(ts.findings).toHaveLength(0)
    expect(py.findings).toHaveLength(0)
    expect(ts.sites[0]!.validated).toBe(true)
    expect(py.sites[0]!.validated).toBe(true)
    expect(ts.sites[0]!.schema).toContain("CreateUser")
    expect(py.sites[0]!.schema).toBe("User")
  })
})

describe("schema presence alone is not validation", () => {
  test("a declared zod schema without a parse call is still a finding", () => {
    const result = scan("http-schema-declared-unparsed.ts")
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]!.severity).toBe("critical")
    expect(result.sites[0]!.validated).toBe(false)
  })

  test("a partial schema used as an endpoint payload is clean without a parse call", () => {
    const result = scan("partial-endpoint.ts")
    expect(result.findings).toHaveLength(0)
    expect(result.sites[0]!.validated).toBe(true)
    expect(result.sites[0]!.schema).toBe("PartialUser")
  })
})

describe("the same boundary with a schema is clean", () => {
  test("zod route and Effect HttpApi endpoints validate their input", () => {
    expect(scan("http-validated.ts").findings).toHaveLength(0)
    expect(scan("http-effect-validated.ts").findings).toHaveLength(0)
    expect(scan("ipc-validated.ts").findings).toHaveLength(0)
    expect(scan("tool-validated.ts").findings).toHaveLength(0)
    expect(scan("mcp-validated.ts").findings).toHaveLength(0)
  })
})

describe("allowlist excludes only with a written justification", () => {
  const path = fixturePath("http-unvalidated.ts")

  test("a justified entry suppresses exactly the matching boundary", () => {
    const result = scan("http-unvalidated.ts", {
      allowlist: [
        {
          path,
          kind: "http",
          symbol: "POST /users",
          reason: "The upstream gateway validates this route before proxying it.",
        },
      ],
    })
    expect(result.findings).toHaveLength(0)
    expect(result.allowlisted).toHaveLength(1)
    expect(result.allowlisted[0]!.entry.reason).toContain("gateway validates")
  })

  test("an entry for another kind or symbol does not suppress the finding", () => {
    const result = scan("http-unvalidated.ts", {
      allowlist: [
        { path, kind: "tool", reason: "Wrong kind must not match an HTTP boundary." },
        { path, kind: "http", symbol: "GET /other", reason: "Wrong symbol must not match this route." },
      ],
    })
    expect(result.findings).toHaveLength(1)
    expect(result.allowlisted).toHaveLength(0)
  })

  test("a missing or trivial justification is rejected at parse time", () => {
    expect(() => parseBoundaryAllowlist(JSON.stringify([{ path }]))).toThrow(BoundaryAllowlistError)
    expect(() => parseBoundaryAllowlist(JSON.stringify([{ path, reason: "   " }]))).toThrow(BoundaryAllowlistError)
    expect(() => parseBoundaryAllowlist(JSON.stringify([{ path, reason: "short" }]))).toThrow(BoundaryAllowlistError)
    expect(() => parseBoundaryAllowlist(JSON.stringify([{ reason: "no path but a long enough reason" }]))).toThrow(
      BoundaryAllowlistError,
    )
  })

  test("the repository allowlist is loadable and every entry names an existing file", () => {
    const allowlistPath = join(ROOT, BOUNDARY_ALLOWLIST_PATH)
    expect(existsSync(allowlistPath)).toBe(true)
    const entries = loadBoundaryAllowlist(allowlistPath)
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.reason.length).toBeGreaterThanOrEqual(12)
      expect(existsSync(join(ROOT, entry.path))).toBe(true)
    }
  })
})

describe("baseline", () => {
  test(
    "no false positive above the tracked baseline on the current boundaries",
    () => {
      const allowlist = loadBoundaryAllowlist(join(ROOT, BOUNDARY_ALLOWLIST_PATH))
      const result = scanBoundaryProject(ROOT, { allowlist })
      const baseline = loadBoundaryBaseline(join(ROOT, BOUNDARY_BASELINE_PATH))
      const comparison = compareBoundaryBaseline(result.findings, baseline)
      expect(comparison.newFindings).toEqual([])
      expect(comparison.ok).toBe(true)
      expect(result.sites.length).toBeGreaterThan(0)
      expect(result.coverage.frameworks.some((entry) => entry.framework === "effect-httpapi")).toBe(true)
      expect(result.coverage.frameworks.some((entry) => entry.framework === "nocowboy-tool")).toBe(true)
    },
    120_000,
  )
})

describe("unsupported frameworks are coverage, not silent passes", () => {
  test("a Spring fixture yields unsupported-framework coverage and no finding", () => {
    const result = scan("unsupported.java")
    expect(result.findings).toHaveLength(0)
    const spring = result.coverage.unsupported.filter((entry) => entry.framework === "spring")
    expect(spring.length).toBeGreaterThanOrEqual(1)
    expect(spring[0]!.reason).toBe("unsupported-framework")
    expect(spring[0]!.language).toBe("java")
    expect(result.coverage.frameworks.find((entry) => entry.framework === "spring")?.supported).toBe(false)
  })

  test("the coverage report names both working adapters", () => {
    const result = scan("http-validated.ts")
    expect(result.coverage.adapters).toEqual(["typescript", "python"])
  })
})

describe("recursive FastAPI generic semantics", () => {
  test("typed containers are clean through scanBoundaryProject", () => {
    const root = makeProject({ "src/typed.py": sourceOf("python-typed-containers.py") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.findings).toHaveLength(0)
      expect(result.sites).toHaveLength(1)
      expect(result.sites[0]!.validated).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("permissive containers are critical through scanBoundaryProject", () => {
    const root = makeProject({ "src/permissive.py": sourceOf("python-permissive-containers.py") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.sites).toHaveLength(5)
      expect(result.findings).toHaveLength(5)
      expect(result.findings.every((finding) => finding.severity === "critical")).toBe(true)
      expect(new Set(result.sites.map((site) => site.symbol))).toEqual(
        new Set(["GET /bare-dict", "GET /dict-any", "GET /optional-dict", "GET /union-dict", "GET /list-dict"]),
      )
      expect(result.sites.filter((site) => !site.validated).every((site) => site.schema === undefined)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("PEP 604 unions are classified by every arm", () => {
    const root = makeProject({ "src/unions.py": sourceOf("python-union-annotations.py") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.sites).toHaveLength(7)
      expect(result.findings).toHaveLength(4)
      expect(result.findings.every((finding) => finding.severity === "critical")).toBe(true)
      expect(new Set(result.findings.map((finding) => result.sites.find((site) => site.line === finding.line)?.symbol))).toEqual(
        new Set(["GET /dict-union", "GET /any-union", "GET /mapping-union", "GET /builtin-dict-union"]),
      )
      const invalidSites = result.sites.filter((site) => !site.validated)
      expect(invalidSites.every((site) => site.schema === undefined)).toBe(true)
      expect(
        result.sites
          .filter((site) => ["GET /str-union", "GET /list-union", "GET /model-union"].includes(site.symbol))
          .every((site) => site.validated),
      ).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("Literal and forward references are validated", () => {
    const root = makeProject({ "src/literals.py": sourceOf("python-literal-forwardref.py") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.sites).toHaveLength(3)
      expect(result.findings).toHaveLength(0)
      expect(result.sites.every((site) => site.validated)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("Annotated validates only its first argument", () => {
    const root = makeProject({ "src/annotated.py": sourceOf("python-annotated.py") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.sites).toHaveLength(3)
      expect(result.findings).toHaveLength(1)
      expect(result.findings[0]!.severity).toBe("critical")
      const invalid = result.sites.find((site) => site.symbol === "POST /annotated-dict")
      expect(invalid?.validated).toBe(false)
      expect(invalid?.schema).toBeUndefined()
      expect(result.sites.filter((site) => site.validated).map((site) => site.symbol)).toEqual([
        "GET /annotated-int",
        "POST /annotated-model",
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a multiline route decorator yields one clean site through scanBoundaryProject", () => {
    const root = makeProject({ "src/orders.py": sourceOf("python-multiline-decorator.py") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.findings).toHaveLength(0)
      expect(result.sites).toHaveLength(1)
      expect(result.sites[0]!.symbol).toBe("POST /orders")
      expect(result.sites[0]!.validated).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("project scan reaches every catalogue entry", () => {
  test("a NestJS controller yields unsupported-framework coverage", () => {
    const root = makeProject({
      "src/users.controller.ts": `declare const Controller: any
declare const Post: any

@Controller("users")
export class UsersController {
  @Post()
  create(body: unknown) {
    return body
  }
}
`,
    })
    try {
      const result = scanBoundaryProject(root)
      expect(result.findings).toHaveLength(0)
      const nest = result.coverage.unsupported.filter((entry) => entry.framework === "nestjs")
      expect(nest.length).toBeGreaterThanOrEqual(1)
      expect(nest[0]!.reason).toBe("unsupported-framework")
      expect(nest[0]!.path).toBe("src/users.controller.ts")
      expect(result.coverage.frameworks.find((entry) => entry.framework === "nestjs")?.supported).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("FastAPI acceptance probes hold through scanBoundaryProject", () => {
    const root = makeProject({
      "src/scalar.py": sourceOf("python-primitive.py"),
      "src/unannotated.py": sourceOf("python-unannotated.py"),
      "src/dict.py": sourceOf("python-dict.py"),
      "src/raw.py": sourceOf("python-unvalidated.py"),
      "src/model.py": sourceOf("python-imported-model.py"),
    })
    try {
      const result = scanBoundaryProject(root)
      expect(result.sites).toHaveLength(5)
      expect(result.findings).toHaveLength(3)
      expect(result.findings.every((finding) => finding.severity === "critical")).toBe(true)
      const paths = new Set(result.findings.map((finding) => finding.path))
      expect(paths.has("src/scalar.py")).toBe(false)
      expect(paths.has("src/model.py")).toBe(false)
      expect(paths.has("src/unannotated.py")).toBe(true)
      expect(paths.has("src/dict.py")).toBe(true)
      expect(paths.has("src/raw.py")).toBe(true)
      const scalar = result.sites.find((site) => site.path === "src/scalar.py")
      expect(scalar?.validated).toBe(true)
      const unannotated = result.sites.find((site) => site.path === "src/unannotated.py")
      expect(unannotated?.validated).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an mcpServer.tool call is not filtered by the project prefilter", () => {
    const root = makeProject({ "src/mcp.ts": sourceOf("mcp-server-receiver.ts") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.findings).toHaveLength(0)
      const site = result.sites.find((entry) => entry.kind === "mcp")
      expect(site?.symbol).toBe("x")
      expect(site?.validated).toBe(true)
      expect(result.coverage.frameworks.some((entry) => entry.framework === "mcp-sdk" && entry.sites === 1)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an api.post unvalidated route yields a critical finding", () => {
    const root = makeProject({ "src/api.ts": sourceOf("http-api-unvalidated.ts") })
    try {
      const result = scanBoundaryProject(root)
      expect(result.findings).toHaveLength(1)
      const finding = result.findings[0]!
      expect(finding.path).toBe("src/api.ts")
      expect(finding.severity).toBe("critical")
      expect(finding.evidence[0]).toContain(`src/api.ts:${finding.line}`)
      expect(result.sites[0]!.framework).toBe("express-like")
      expect(result.sites[0]!.symbol).toBe("POST /users")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("nested and partial schemas are understood", () => {
  test("a nested zod schema is detected and the boundary is clean", () => {
    const analysis = analyzeBoundaryFile({
      path: fixturePath("http-validated.ts"),
      source: sourceOf("http-validated.ts"),
    })
    const schema = analysis.schemas.find((entry) => entry.name === "CreateUser")
    expect(schema?.framework).toBe("zod")
    expect(schema?.nested).toContain("profile")
    expect(scan("http-validated.ts").findings).toHaveLength(0)
  })

  test("a valid partial zod schema is detected and not flagged", () => {
    const analysis = analyzeBoundaryFile({
      path: fixturePath("partial.ts"),
      source: sourceOf("partial.ts"),
    })
    const schema = analysis.schemas.find((entry) => entry.name === "PartialUser")
    expect(schema?.partial).toBe(true)
    expect(scan("partial.ts").findings).toHaveLength(0)
  })

  test("a nested pydantic model is detected and the boundary is clean", () => {
    const analysis = analyzeBoundaryFile({
      path: fixturePath("python-validated.py"),
      source: sourceOf("python-validated.py"),
    })
    const schema = analysis.schemas.find((entry) => entry.name === "User")
    expect(schema?.framework).toBe("pydantic")
    expect(schema?.nested).toContain("Address")
    expect(scan("python-validated.py").findings).toHaveLength(0)
  })
})

describe("inventory", () => {
  test("inventory lists sites, schemas and validation points across files", () => {
    const inventory = inventoryBoundaries([
      { path: fixturePath("http-validated.ts"), source: sourceOf("http-validated.ts") },
      { path: fixturePath("unsupported.java"), source: sourceOf("unsupported.java") },
    ])
    expect(inventory.sites).toHaveLength(1)
    expect(inventory.schemas.some((schema) => schema.name === "CreateUser")).toBe(true)
    expect(inventory.validations.length).toBeGreaterThan(0)
    expect(inventory.unsupported.some((entry) => entry.reason === "unsupported-framework")).toBe(true)
  })
})

describe("rule registration", () => {
  test("the rule is registered for typescript and python in CORE_RULES", () => {
    const registry = coreRegistry()
    expect(registry.get("typescript", BOUNDARY_RULE_ID)).toBeDefined()
    expect(registry.get("python", BOUNDARY_RULE_ID)).toBeDefined()
    expect(registry.get("typescript", BOUNDARY_RULE_ID)?.detector).toBe("deterministic")
    expect(BOUNDARY_RULES).toHaveLength(2)
    expect(registry.size).toBeGreaterThan(0)
  })
})
