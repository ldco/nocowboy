import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  STACK_CATALOG,
  STACK_CONFORMANCE_SUITE,
  STACK_RULES,
  createStackPackRegistry,
  detectStacks,
  discoverLocalStackPacks,
  implementedStackIds,
  readStackDetectionInput,
  renderStackSection,
  renderStackSummary,
  runStackAudit,
  scanStack,
  stackRuleId,
  StackPackConformanceError,
  StackPackRegistry,
  compileLocalStackPack,
  MissingStackConformanceError,
  type StackDetectionInput,
  type StackPack,
  type StackSource,
} from "../../../../src/nocowboy/audit/stacks"
import { NEXTJS_PACK } from "../../../../src/nocowboy/audit/stacks/packs/nextjs"
import { SVELTEKIT_PACK } from "../../../../src/nocowboy/audit/stacks/packs/sveltekit"
import { NUXT_PACK } from "../../../../src/nocowboy/audit/stacks/packs/nuxt"
import { isStackManifestPath } from "../../../../src/nocowboy/audit/stacks/manifest"
import { renderSemanticPrompt } from "../../../../src/nocowboy/audit/semantic/prompt"
import { buildSemanticSlice } from "../../../../src/nocowboy/audit/semantic/slice"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"
import { runSemanticAudit } from "../../../../src/nocowboy/audit/semantic/pipeline"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-stacks-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function source(path: string, source: string): StackSource {
  return { path, source }
}

function detectionInput(files: readonly StackSource[]): StackDetectionInput {
  return {
    paths: files.map((file) => file.path),
    manifests: files.filter((file) => isStackManifestPath(file.path)),
  }
}

function json(value: unknown): string {
  return JSON.stringify(value)
}

const NEXT_PROJECT = [
  source("package.json", json({ name: "web", dependencies: { next: "15.0.0", react: "19.0.0" } })),
  source("next.config.ts", "export default {}\n"),
  source("app/page.tsx", "export default function Page() {\n  return <p>ok</p>\n}\n"),
]

const SVELTEKIT_PROJECT = [
  source("package.json", json({ name: "docs", dependencies: { "@sveltejs/kit": "2.0.0", svelte: "5.0.0" } })),
  source("svelte.config.js", "export default {}\n"),
  source("src/routes/+page.server.ts", "export const load = () => ({ name: \"ok\" })\n"),
]

const NUXT_PROJECT = [
  source("package.json", json({ name: "site", dependencies: { nuxt: "4.0.0" } })),
  source("nuxt.config.ts", "export default defineNuxtConfig({})\n"),
  source("server/api/users.ts", "export default defineEventHandler(() => ({ ok: true }))\n"),
]

const MONOREPO = [
  source("package.json", json({ name: "root", private: true, workspaces: ["apps/*"] })),
  source("apps/web/package.json", json({ name: "web", dependencies: { next: "15.0.0" } })),
  source("apps/web/app/page.tsx", "export default function Page() {\n  return <p>web</p>\n}\n"),
  source("apps/docs/package.json", json({ name: "docs", dependencies: { "@sveltejs/kit": "2.0.0" } })),
  source("apps/docs/svelte.config.js", "export default {}\n"),
  source("apps/docs/src/routes/+page.svelte", "<p>docs</p>\n"),
]

describe("stack detection", () => {
  test("detects Next.js from a dependency, config file and App Router convention", () => {
    const detection = detectStacks(detectionInput(NEXT_PROJECT))
    const next = detection.stacks.find((stack) => stack.id === "nextjs")
    if (!next) throw new Error("Next.js was not detected")
    expect(next.priority).toBe("P1")
    expect(next.packageRoot).toBe("")
    expect(next.evidence.some((entry) => entry.includes("declares next"))).toBe(true)
    expect(next.evidence.some((entry) => entry.includes("next.config.ts"))).toBe(true)
    expect(next.evidence.some((entry) => entry.includes("app/page.tsx"))).toBe(true)
    expect(detection.unsupported).toEqual([])
  })

  test("detects SvelteKit from its dependency and +page.server convention", () => {
    const detection = detectStacks(detectionInput(SVELTEKIT_PROJECT))
    const kit = detection.stacks.find((stack) => stack.id === "sveltekit")
    if (!kit) throw new Error("SvelteKit was not detected")
    expect(kit.priority).toBe("P0")
    expect(kit.evidence.some((entry) => entry.includes("svelte.config.js"))).toBe(true)
  })

  test("detects Nuxt from its dependency, config file and server route convention", () => {
    const detection = detectStacks(detectionInput(NUXT_PROJECT))
    const nuxt = detection.stacks.find((stack) => stack.id === "nuxt")
    if (!nuxt) throw new Error("Nuxt was not detected")
    expect(nuxt.evidence.some((entry) => entry.includes("server/api/users.ts"))).toBe(true)
  })

  test("config alone detects a stack even without a manifest", () => {
    const detection = detectStacks(
      detectionInput([source("next.config.ts", "export default {}\n"), source("app/page.tsx", "export default 1\n")]),
    )
    expect(detection.stacks.map((stack) => stack.id)).toContain("nextjs")
    expect(detection.packages).toBe(1)
  })

  test("a monorepo detects one stack per package root", () => {
    const detection = detectStacks(detectionInput(MONOREPO))
    const pairs = detection.stacks.map((stack) => `${stack.packageRoot}:${stack.id}`).sort()
    expect(pairs).toEqual(["apps/docs:sveltekit", "apps/web:nextjs"])
    expect(detection.packages).toBe(3)
  })

  test("a detected framework with no pack is unsupported, never silently clean", () => {
    const detection = detectStacks(
      detectionInput([
        source("package.json", json({ name: "site", dependencies: { astro: "5.0.0" } })),
        source("astro.config.mjs", "export default {}\n"),
      ]),
    )
    expect(detection.stacks).toEqual([])
    expect(detection.unsupported.map((entry) => entry.framework)).toEqual(["astro"])
    expect(detection.unsupported[0]?.reason).toBe("unsupported-stack")
  })

  test("non-JavaScript manifests feed detection (FastAPI from pyproject.toml)", () => {
    const detection = detectStacks(
      detectionInput([
        source("pyproject.toml", '[project]\nname = "svc"\ndependencies = [\n  "fastapi>=0.115",\n]\n'),
      ]),
    )
    expect(detection.stacks.map((entry) => entry.id)).toContain("fastapi")
    expect(detection.unsupported).toEqual([])
  })
})

describe("stack registry conformance", () => {
  test("a loader without a conformance suite is refused", () => {
    expect(
      () => new StackPackRegistry([{ id: "ghost", load: async () => NEXTJS_PACK }]),
    ).toThrow(MissingStackConformanceError)
  })

  test("a pack without detection does not register", async () => {
    const broken: StackPack = { ...NEXTJS_PACK, id: "nextjs", detection: { dependencies: [], configFiles: [], conventions: [] } }
    const registry = new StackPackRegistry([{ id: "nextjs", load: async () => broken }])
    await expect(registry.load("nextjs")).rejects.toBeInstanceOf(StackPackConformanceError)
  })

  test("a pack without a corpus or prompt does not register", async () => {
    const noCorpus: StackPack = { ...NEXTJS_PACK, corpus: { clean: [], defect: [] } }
    const issues = STACK_CONFORMANCE_SUITE.run({ pack: noCorpus })
    expect(issues.some((issue) => issue.check === "corpus")).toBe(true)

    const noPrompt: StackPack = { ...NEXTJS_PACK, semantic: { focus: [], idioms: [], contextRecipe: [] } }
    const promptIssues = STACK_CONFORMANCE_SUITE.run({ pack: noPrompt })
    expect(promptIssues.some((issue) => issue.check === "prompt")).toBe(true)
  })

  test("every shipped pack passes its own bad/good fixtures and corpus", async () => {
    const registry = createStackPackRegistry()
    for (const id of registry.ids()) {
      const pack = await registry.load(id)
      expect(pack?.rules.length).toBeGreaterThan(0)
      for (const rule of pack?.rules ?? []) {
        expect(rule.match({ path: rule.examples.path, source: rule.examples.bad }).length).toBeGreaterThan(0)
        expect(rule.match({ path: rule.examples.path, source: rule.examples.good })).toEqual([])
      }
    }
  })
})

describe("stack rules actually run", () => {
  test("a Next.js defect fixture produces its pack rule", async () => {
    const files = [
      ...NEXT_PROJECT,
      source("lib/keys.ts", "export const stripeKey = process.env.NEXT_PUBLIC_STRIPE_SECRET\n"),
    ]
    const result = await runStackAudit({
      registry: createStackPackRegistry(),
      detection: detectionInput(files),
      files,
    })
    const finding = result.findings.find((entry) => entry.ruleId === stackRuleId("nextjs", "public-secret"))
    expect(finding?.path).toBe("lib/keys.ts")
    expect(finding?.language).toBe("typescript")
    expect(result.coverage.find((entry) => entry.id === "nextjs")?.status).toBe("checked")
  })

  test("the SvelteKit clean fixture produces no finding", async () => {
    const result = await runStackAudit({
      registry: createStackPackRegistry(),
      detection: detectionInput(SVELTEKIT_PROJECT),
      files: SVELTEKIT_PROJECT,
    })
    expect(result.findings).toEqual([])
    expect(result.coverage.find((entry) => entry.id === "sveltekit")?.findings).toBe(0)
  })

  test("an unsupported framework is an unchecked coverage row with its name", async () => {
    const files = [
      source("package.json", json({ name: "site", dependencies: { astro: "5.0.0" } })),
      source("astro.config.mjs", "export default {}\n"),
      source("src/pages/index.astro", "<h1>hi</h1>\n"),
    ]
    const result = await runStackAudit({
      registry: createStackPackRegistry(),
      detection: detectionInput(files),
      files,
    })
    const row = result.coverage.find((entry) => entry.id === "astro")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("astro")
  })

  test("rule findings use the registry id and carry evidence", () => {
    const findings = scanStack(NEXTJS_PACK, [source("lib/keys.ts", "export const k = process.env.NEXT_PUBLIC_API_SECRET\n")])
    expect(findings).toHaveLength(1)
    expect(findings[0]?.ruleId).toBe("stack/nextjs/public-secret")
    expect(findings[0]?.evidence[0]).toContain("NEXT_PUBLIC_API_SECRET")
  })
})

describe("stack catalogue matrix", () => {
  test("implemented packs match the loader set and the registry rules", () => {
    const registry = createStackPackRegistry()
    expect(registry.ids()).toEqual(implementedStackIds())
    expect(implementedStackIds()).toEqual([
      "actix",
      "axum",
      "echo",
      "fastapi",
      "fiber",
      "gin",
      "go-net-http",
      "gorm",
      "nextjs",
      "nuxt",
      "pydantic",
      "sqlalchemy",
      "sveltekit",
    ])
    const core = coreRegistry()
    for (const rule of STACK_RULES) expect(core.get(rule.language, rule.id)?.id).toBe(rule.id)
  })

  test("P0, P1 and declared-but-absent entries are recorded", () => {
    const priorities = new Set(STACK_CATALOG.map((entry) => entry.priority))
    expect(priorities.has("P0")).toBe(true)
    expect(priorities.has("P1")).toBe(true)
    const astro = STACK_CATALOG.find((entry) => entry.id === "astro")
    expect(astro?.implemented).toBe(false)
    expect(astro?.kind).toBe("framework")
    const node = STACK_CATALOG.find((entry) => entry.id === "node")
    expect(node?.kind).toBe("runtime")
  })

  test("the report has a stack section with status and framework names", async () => {
    const result = await runStackAudit({
      registry: createStackPackRegistry(),
      detection: detectionInput(NUXT_PROJECT),
      files: NUXT_PROJECT,
    })
    const text = renderStackSection(result.coverage).join("\n")
    expect(text).toContain("## Stack packs")
    expect(text).toContain("`nuxt`")
    expect(text).toContain("checked")
    expect(renderStackSummary(result.coverage)).toContain("1 checked")
  })
})

describe("workflow wiring", () => {
  test("detected framework rules run and an unsupported stack is an unchecked zone", async () => {
    const root = project({
      "package.json": json({ name: "web", dependencies: { next: "15.0.0" } }),
      "next.config.ts": "export default {}\n",
      "app/page.tsx": '"use client"\nexport default function Page() {\n  return <p>ok</p>\n}\n',
      "lib/keys.ts": "export const k = process.env.NEXT_PUBLIC_STRIPE_SECRET\n",
      "astro.config.mjs": "export default {}\n",
      "src/pages/index.astro": "<h1>hi</h1>\n",
    })
    const result = await runAuditWorkflow({ root, mode: "full", seenPath: null, cachePath: null })
    const finding = result.findings.find((entry) => entry.ruleId === "stack/nextjs/public-secret")
    expect(finding?.path).toBe("lib/keys.ts")
    const next = result.stacks.coverage.find((entry) => entry.id === "nextjs")
    expect(next?.status).toBe("checked")
    expect(next?.ranRules).toContain("stack/nextjs/public-secret")
    expect(result.sections.unchecked.some((zone) => zone.subsystem === "stack:astro")).toBe(true)
    expect(result.sections.unchecked.find((zone) => zone.subsystem === "stack:astro")?.reason).toContain("astro")
  })
})

describe("semantic prompt", () => {
  test("a detected pack's recipe is rendered into the prompt", () => {
    const slice = buildSemanticSlice({
      subsystem: "typescript",
      language: "typescript",
      files: ["app/page.tsx"],
    })
    const prompt = renderSemanticPrompt({
      language: "typescript",
      pack: { language: "typescript", title: "TypeScript", idioms: ["types"] },
      slice,
      stacks: [{ id: NEXTJS_PACK.id, title: NEXTJS_PACK.title, ...NEXTJS_PACK.semantic }],
    })
    expect(prompt).toContain("## Stack pack focus")
    expect(prompt).toContain(NEXTJS_PACK.semantic.focus[0]!)
    expect(prompt).toContain("### Next.js (`nextjs`)")
  })

  test("the pipeline passes the detected stack recipe to the agent", async () => {
    const prompts: string[] = []
    const audit = await runSemanticAudit({
      subsystems: [
        {
          name: "typescript",
          language: "typescript",
          files: ["app/page.tsx"],
          pack: {
            language: "typescript",
            title: "TypeScript",
            detection: { extensions: ["ts"], manifests: ["package.json"] },
            parser: { parse: true, definitions: true, calls: true, confidence: "exact" },
            rules: [],
            security: [],
            idioms: ["types"],
            testConventions: [],
            source: "fixture",
            version: "1.0.0",
          },
          stacks: [{ id: NEXTJS_PACK.id, title: NEXTJS_PACK.title, ...NEXTJS_PACK.semantic }],
        },
      ],
      agent: {
        async analyze(request) {
          prompts.push(request.prompt)
          return []
        },
      },
    })
    expect(audit.statuses[0]?.status).toBe("clean")
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain("## Stack pack focus")
    expect(prompts[0]).toContain(NEXTJS_PACK.semantic.idioms[0]!)
  })
})

const LOCAL_PACK = {
  id: "custom",
  title: "Custom Kit",
  language: "typescript",
  frameworks: ["custom-kit"],
  priority: "P2",
  detection: { dependencies: ["custom-kit"], configFiles: [], conventions: [] },
  rules: [
    {
      id: "custom-secret",
      severity: "error",
      scope: "src/**",
      message: "a custom secret is used",
      pattern: "CUSTOM_SECRET",
      examples: { path: "src/feature.ts", bad: "const x = CUSTOM_SECRET\n", good: "const x = 'public'\n" },
      rationale: "the custom runtime exposes it globally",
      fix: "read it from the custom config",
    },
  ],
  semantic: {
    focus: ["custom secret usage"],
    idioms: ["`CUSTOM_SECRET` is a global"],
    contextRecipe: ["the feature module"],
  },
  corpus: {
    clean: [{ id: "clean", files: [{ path: "src/feature.ts", source: "const x = 'public'\n" }] }],
    defect: [
      {
        id: "defect",
        files: [{ path: "src/feature.ts", source: "const x = CUSTOM_SECRET\n" }],
        expected: [{ ruleId: "custom-secret", path: "src/feature.ts" }],
      },
    ],
  },
}

function localProject(pack: unknown = LOCAL_PACK): string {
  return project({
    "package.json": json({ name: "app", dependencies: { "custom-kit": "1.0.0" } }),
    "src/feature.ts": "const x = CUSTOM_SECRET\n",
    ".nocowboy/audit/stacks/custom/stack.json": json(pack),
  })
}

describe("P2 local packs", () => {
  test("a local pack is detected, loaded and run without a core change", async () => {
    const root = localProject()
    const registry = createStackPackRegistry({ root })
    expect(registry.ids()).toContain("custom")
    expect(STACK_CATALOG.map((entry) => entry.id)).not.toContain("custom")

    const result = await runStackAudit({
      registry,
      detection: readStackDetectionInput(root),
      readFile: (path) => {
        try {
          return readFileSync(join(root, path), "utf-8")
        } catch {
          return undefined
        }
      },
    })
    expect(result.findings.map((finding) => finding.ruleId)).toContain("stack/custom/custom-secret")
    const row = result.coverage.find((entry) => entry.id === "custom")
    expect(row?.status).toBe("checked")
    expect(row?.priority).toBe("P2")
  })

  test("a local pack without detection or corpus does not register", async () => {
    const root = localProject({ ...LOCAL_PACK, detection: { dependencies: [], configFiles: [], conventions: [] } })
    const discovery = discoverLocalStackPacks(root)
    expect(discovery.ids).toEqual([])
    expect(discovery.errors[0]?.message).toContain("detection")
    const registry = createStackPackRegistry({ root })
    expect(registry.has("custom")).toBe(false)
    expect(registry.discoveryErrors()).toHaveLength(1)
  })

  test("a broken local pack is reported unchecked, not silently skipped", async () => {
    const root = localProject({ ...LOCAL_PACK, rules: [] })
    const registry = createStackPackRegistry({ root })
    const result = await runStackAudit({
      registry,
      detection: readStackDetectionInput(root),
      readFile: () => undefined,
    })
    const row = result.coverage.find((entry) => entry.id === "custom")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("failed to load")
  })

  test("compileLocalStackPack rejects a pack id that differs from its directory", () => {
    expect(() => compileLocalStackPack({ ...LOCAL_PACK, id: "other" }, "custom")).toThrow()
  })
})
