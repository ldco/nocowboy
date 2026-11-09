import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { coreRegistry } from "@/nocowboy/audit/registry"
import { runAuditWorkflow } from "@/nocowboy/audit/workflow"
import {
  DESIGN_BLOCKING_CHECKS,
  DESIGN_OWN_RULE_IDS,
  DESIGN_RULE_IDS,
  DESIGN_RULE_IDS_ALL,
  DESIGN_RULES,
  DESIGN_ZONES,
  REUSED_DESIGN_RULE_IDS,
  compareSnapshots,
  detect,
  parseCssFile,
  renderDesignSection,
  runDesignAudit,
  type DesignResult,
  type SourceFile,
  type VisualSnapshot,
} from "@/nocowboy/audit/design"

function files(record: Record<string, string>): SourceFile[] {
  return Object.entries(record).map(([path, source]) => ({ path, source }))
}

const CLEAN: SourceFile[] = files({
  "src/tokens.css": [
    ":root {",
    "  --color-bg: #ffffff;",
    "  --color-text: #111111;",
    "  --color-primary: #0055cc;",
    "  --color-border: #d0d0d0;",
    "  --space-2: 8px;",
    "  --space-4: 16px;",
    "  --radius-sm: 4px;",
    "  --shadow-sm: 0 1px 2px #00000014;",
    "  --font-sans: Inter, system-ui, sans-serif;",
    "  --font-size-body: 16px;",
    "  --font-size-title: 32px;",
    "  --line-height-body: 1.5;",
    "  --z-base: 1;",
    "}",
    "@media (prefers-color-scheme: dark) {",
    "  :root {",
    "    --color-bg: #101010;",
    "    --color-text: #f5f5f5;",
    "  }",
    "}",
  ].join("\n"),
  "src/app.css": [
    ".card {",
    "  background-color: var(--color-bg);",
    "  color: var(--color-text);",
    "  padding: var(--space-4);",
    "  border: 1px solid var(--color-border);",
    "  border-radius: var(--radius-sm);",
    "  box-shadow: var(--shadow-sm);",
    "  font-family: var(--font-sans);",
    "  font-size: var(--font-size-body);",
    "  line-height: var(--line-height-body);",
    "  max-width: 70ch;",
    "  z-index: var(--z-base);",
    "}",
    ".card-title {",
    "  font-size: var(--font-size-title);",
    "  line-height: 1.2;",
    "  color: var(--color-text);",
    "}",
    ".btn, .btn-primary, .btn-secondary {",
    "  color: var(--color-text);",
    "  background-color: var(--color-bg);",
    "  border: 1px solid var(--color-border);",
    "  padding: var(--space-2);",
    "}",
    ".btn:hover { background-color: var(--color-border); }",
    ".btn:focus-visible { box-shadow: var(--shadow-sm); }",
    ".btn:active { background-color: var(--color-border); }",
    ".btn:disabled { color: var(--color-border); background-color: var(--color-bg); }",
    ".link { color: var(--color-primary); }",
    "@media (min-width: 640px) {",
    "  .card { padding: var(--space-4); }",
    "}",
    "@media (min-width: 1024px) {",
    "  .card { max-width: 70ch; }",
    "}",
  ].join("\n"),
  "src/index.html": [
    "<body>",
    '  <div class="card"><h1 class="card-title">Title</h1></div>',
    '  <button class="btn btn-primary">Go</button>',
    '  <button class="btn btn-secondary">Back</button>',
    '  <a class="link" href="#">More</a>',
    "</body>",
  ].join("\n"),
})

interface Case {
  id: string
  files: SourceFile[]
  expectedRules: string[]
  snapshots?: readonly VisualSnapshot[]
}

const CASES: readonly Case[] = [
  {
    id: "token-hardcoded-color",
    files: files({ "src/a.css": ".a { color: #ff0000; }", "src/index.html": '<div class="a"></div>' }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.hardcodedColor],
  },
  {
    id: "token-magic-spacing",
    files: files({ "src/a.css": ".a { padding: 13px; }", "src/index.html": '<div class="a"></div>' }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.magicSpacing],
  },
  {
    id: "token-undefined",
    files: files({ "src/a.css": ".a { color: var(--missing); }", "src/index.html": '<div class="a"></div>' }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.undefinedToken],
  },
  {
    id: "token-unused",
    files: files({
      "src/a.css": ":root { --unused: 4px; --color-text: #111111; }\n.a { color: var(--color-text); }",
      "src/index.html": '<div class="a"></div>',
    }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.unusedToken],
  },
  {
    id: "dead-selector",
    files: files({ "src/a.css": ".ghost { color: #111111; }", "src/index.html": '<div class="real"></div>' }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.unusedSelector],
  },
  {
    id: "token-hardcoded-radius",
    files: files({ "src/a.css": ".a { border-radius: 6px; }" }),
    expectedRules: [DESIGN_RULE_IDS.tokenHardcodedRadius],
  },
  {
    id: "token-hardcoded-shadow",
    files: files({ "src/a.css": ".a { box-shadow: 0 2px 4px rgba(0,0,0,0.3); }" }),
    expectedRules: [DESIGN_RULE_IDS.tokenHardcodedShadow],
  },
  {
    id: "token-hardcoded-font",
    files: files({ "src/a.css": ".a { font-family: Arial, sans-serif; }" }),
    expectedRules: [DESIGN_RULE_IDS.tokenHardcodedFont],
  },
  {
    id: "token-duplicate",
    files: files({ "src/a.css": ":root { --x: 1px; --x: 2px; }" }),
    expectedRules: [DESIGN_RULE_IDS.tokenDuplicate],
  },
  {
    id: "token-drift",
    files: files({ "src/a.css": ":root { --x: 1px; }", "src/b.css": ":root { --x: 2px; }" }),
    expectedRules: [DESIGN_RULE_IDS.tokenDrift],
  },
  {
    id: "typography-hardcoded-size",
    files: files({ "src/a.css": ":root { --type: 1px; }\n.a { font-size: 16px; }" }),
    expectedRules: [DESIGN_RULE_IDS.typographyHardcodedSize],
  },
  {
    id: "typography-line-height",
    files: files({ "src/a.css": ".a { font-size: 16px; line-height: 0.8; }" }),
    expectedRules: [DESIGN_RULE_IDS.typographyLineHeight],
  },
  {
    id: "typography-long-measure",
    files: files({ "src/a.css": ".a { max-width: 120ch; }" }),
    expectedRules: [DESIGN_RULE_IDS.typographyLongMeasure],
  },
  {
    id: "typography-scale",
    files: files({ "src/a.css": ".a { font-size: 15px; }\n.b { font-size: 16px; }" }),
    expectedRules: [DESIGN_RULE_IDS.typographyInconsistentScale],
  },
  {
    id: "color-contrast",
    files: files({ "src/a.css": ".a { color: #999999; background-color: #ffffff; }" }),
    expectedRules: [DESIGN_RULE_IDS.colorContrast],
  },
  {
    id: "theme-unpaired",
    files: files({ "src/a.css": "@media (prefers-color-scheme: dark) { :root { --color-bg: #000000; } }" }),
    expectedRules: [DESIGN_RULE_IDS.themeUnpairedForeground],
  },
  {
    id: "state-missing-focus",
    files: files({ "src/a.css": ".btn:hover { color: #333333; }" }),
    expectedRules: [DESIGN_RULE_IDS.stateMissingFocusVisible],
  },
  {
    id: "state-focus-outline",
    files: files({ "src/a.css": ".btn:focus { outline: none; }" }),
    expectedRules: [DESIGN_RULE_IDS.stateFocusOutlineRemoved],
  },
  {
    id: "component-inconsistent",
    files: files({
      "src/a.css": [
        ".btn { }",
        ".btn-primary { color: #111111; background: #ffffff; }",
        ".btn-secondary { color: #111111; background: #ffffff; }",
        ".btn-ghost { color: #111111; }",
      ].join("\n"),
    }),
    expectedRules: [DESIGN_RULE_IDS.componentInconsistentVariant],
  },
  {
    id: "layout-breakpoints",
    files: files({
      "src/a.css": [480, 640, 768, 900, 1024]
        .map((width) => `@media (min-width: ${width}px) { .a { color: #111111; } }`)
        .join("\n"),
    }),
    expectedRules: [DESIGN_RULE_IDS.layoutAdHocBreakpoint],
  },
  {
    id: "layout-overflow",
    files: files({ "src/a.css": "html { overflow: hidden; }" }),
    expectedRules: [DESIGN_RULE_IDS.layoutRootOverflowHidden],
  },
  {
    id: "layout-z-index-extreme",
    files: files({ "src/a.css": ".a { z-index: 9999; }" }),
    expectedRules: [DESIGN_RULE_IDS.layoutZIndexExtreme],
  },
  {
    id: "layout-z-index-scale",
    files: files({
      "src/a.css": Array.from({ length: 9 }, (_, index) => `.a${index} { z-index: ${index + 1}; }`).join("\n"),
    }),
    expectedRules: [DESIGN_RULE_IDS.layoutZIndexScale],
  },
  {
    id: "css-id",
    files: files({ "src/a.css": "#app { color: #111111; }" }),
    expectedRules: [DESIGN_RULE_IDS.cssIdSelector],
  },
  {
    id: "css-specificity",
    files: files({ "src/a.css": ".a .b .c .d .e { color: #111111; }" }),
    expectedRules: [DESIGN_RULE_IDS.cssHighSpecificity],
  },
  {
    id: "css-duplicate",
    files: files({ "src/a.css": ".a { color: red; color: blue; }" }),
    expectedRules: [DESIGN_RULE_IDS.cssDuplicateDeclaration],
  },
  {
    id: "css-redundant",
    files: files({ "src/a.css": ".a { color: red; color: red; }" }),
    expectedRules: [DESIGN_RULE_IDS.cssRedundantDeclaration],
  },
  {
    id: "css-empty-rule",
    files: files({ "src/a.css": ".a { }" }),
    expectedRules: [DESIGN_RULE_IDS.cssEmptyRule],
  },
  {
    id: "css-important-outside-layer",
    files: files({ "src/a.css": "@layer base;\n.a { color: red !important; }" }),
    expectedRules: [DESIGN_RULE_IDS.cssImportantOutsideLayer],
  },
  {
    id: "css-important",
    files: files({ "src/a.css": ".a { color: red !important; }" }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.important],
  },
  {
    id: "css-z-index",
    files: files({ "src/a.css": ".a { z-index: 5; }" }),
    expectedRules: [REUSED_DESIGN_RULE_IDS.zIndex],
  },
  {
    id: "visual-digest",
    files: [],
    snapshots: [{ id: "home", path: "shots/home.png", baseline: { digest: "aaa" }, current: { digest: "bbb" } }],
    expectedRules: [DESIGN_RULE_IDS.visualRegression],
  },
  {
    id: "visual-pixels",
    files: [],
    snapshots: [
      {
        id: "home",
        path: "shots/home.png",
        baseline: { digest: "same", pixels: new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255]) },
        current: { digest: "same", pixels: new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255]) },
      },
    ],
    expectedRules: [DESIGN_RULE_IDS.visualRegression],
  },
]

function runCase(entry: Case, only?: readonly string[]): DesignResult {
  return detect({
    files: entry.files,
    ...(only ? { only } : {}),
    ...(entry.snapshots ? { snapshots: entry.snapshots } : {}),
  })
}

describe("clean corpus", () => {
  test("a well-tokenised, accessible tree produces no finding", () => {
    const result = detect({ files: CLEAN })
    expect(result.findings.map((finding) => `${finding.ruleId} ${finding.path}:${finding.line}`)).toEqual([])
  })

  test("every zone is named and only a provable absence is unchecked", () => {
    const result = detect({ files: CLEAN })
    const status = new Map(result.coverage.entries.map((entry) => [entry.id, entry.status]))
    expect(result.coverage.entries.length).toBe(DESIGN_ZONES.length)
    expect(status.get("tokens")).toBe("checked")
    expect(status.get("typography")).toBe("checked")
    expect(status.get("color-contrast")).toBe("checked")
    expect(status.get("themes")).toBe("checked")
    expect(status.get("semantic-colors")).toBe("checked")
    expect(status.get("interaction-states")).toBe("checked")
    expect(status.get("components")).toBe("checked")
    expect(status.get("breakpoints")).toBe("checked")
    expect(status.get("overflow")).toBe("checked")
    expect(status.get("z-index")).toBe("checked")
    expect(status.get("specificity")).toBe("checked")
    expect(status.get("dead-css")).toBe("checked")
    expect(status.get("cascade-layers")).toBe("unchecked")
    expect(status.get("visual-regression")).toBe("unchecked")
    expect(status.get("font-performance")).toBe("manual")
    expect(result.coverage.findings).toBe(0)
  })

  test("no stylesheets yields empty zones with a reason, never a false clean", () => {
    const result = detect({ files: files({ "src/app.ts": "export const x = 1\n" }) })
    expect(result.findings).toEqual([])
    const tokens = result.coverage.entries.find((entry) => entry.id === "tokens")
    expect(tokens?.status).toBe("empty")
    expect(tokens?.reason).toContain("no stylesheets")
  })
})

describe("rule corpus: each rule fires on its defect", () => {
  for (const entry of CASES) {
    test(`${entry.id} trips exactly ${entry.expectedRules.join(", ")}`, () => {
      const result = runCase(entry, entry.expectedRules)
      expect(result.findings.map((finding) => finding.ruleId).sort()).toEqual([...entry.expectedRules].sort())
      for (const finding of result.findings) {
        expect(finding.path.trim().length).toBeGreaterThan(0)
        expect(finding.line).toBeGreaterThanOrEqual(1)
        expect(finding.evidence.length).toBeGreaterThan(0)
        expect(finding.message.trim().length).toBeGreaterThan(0)
        expect(finding.repro.trim().length).toBeGreaterThan(0)
        expect(DESIGN_RULE_IDS_ALL.has(finding.ruleId)).toBe(true)
      }
    })
  }

  test("every advertised rule has a defect case", () => {
    const covered = new Set(CASES.flatMap((entry) => entry.expectedRules))
    for (const ruleId of DESIGN_RULE_IDS_ALL) {
      expect({ ruleId, covered: covered.has(ruleId) }).toEqual({ ruleId, covered: true })
    }
  })
})

describe("blocking is only advertised with clean evidence", () => {
  test("every blocking rule is silent on the clean corpus", () => {
    for (const ruleId of DESIGN_BLOCKING_CHECKS) {
      const result = detect({ files: CLEAN, only: [ruleId] })
      expect({ ruleId, findings: result.findings.length }).toEqual({ ruleId, findings: 0 })
    }
  })

  test("blocking checks are exactly the own rules", () => {
    expect([...DESIGN_BLOCKING_CHECKS].sort()).toEqual([...DESIGN_OWN_RULE_IDS].sort())
  })
})

describe("precision boundaries", () => {
  test("hardcoded font size needs a type vocabulary, not any token", () => {
    const result = detect({
      files: files({ "src/a.css": ":root { --color-text: #111111; }\n.a { font-size: 16px; }" }),
    })
    expect(result.findings.some((finding) => finding.ruleId === DESIGN_RULE_IDS.typographyHardcodedSize)).toBe(false)
  })

  test("contrast uses the WCAG AA threshold on resolved pairs", () => {
    const pair = (color: string) =>
      files({
        "src/a.css": [
          ":root {",
          `  --fg: ${color};`,
          "  --bg: #ffffff;",
          "}",
          ".a { color: var(--fg); background-color: var(--bg); }",
        ].join("\n"),
      })
    expect(detect({ files: pair("#767676") }).findings).toEqual([])
    expect(detect({ files: pair("#777777") }).findings.map((finding) => finding.ruleId)).toEqual([
      DESIGN_RULE_IDS.colorContrast,
    ])
  })

  test("var() fallback pairs are progressive enhancement, not duplicate declarations", () => {
    const result = detect({
      files: files({ "src/a.css": ".a { color: var(--color-text); color: var(--color-fallback); }" }),
    })
    expect(result.findings.some((finding) => finding.ruleId === DESIGN_RULE_IDS.cssDuplicateDeclaration)).toBe(false)
  })

  test("z-index 9998 is silent while 9999 is extreme", () => {
    const at = (value: number) => files({ "src/a.css": `.a { z-index: ${value}; }` })
    expect(detect({ files: at(9998) }).findings.some((finding) => finding.ruleId === DESIGN_RULE_IDS.layoutZIndexExtreme)).toBe(false)
    expect(detect({ files: at(9999) }).findings.map((finding) => finding.ruleId)).toContain(
      DESIGN_RULE_IDS.layoutZIndexExtreme,
    )
  })
})

describe("visual regressions", () => {
  test("a missing artifact is unchecked and named, not clean", () => {
    const snapshots: VisualSnapshot[] = [
      { id: "home", path: "shots/home.png", baseline: { digest: "aaa" } },
      { id: "settings", path: "shots/settings.png", current: { digest: "bbb" } },
    ]
    const result = detect({ files: [], snapshots })
    expect(result.findings).toEqual([])
    const zone = result.coverage.entries.find((entry) => entry.id === "visual-regression")
    expect(zone?.status).toBe("unchecked")
    expect(result.coverage.uncoveredVisuals.map((entry) => entry.id)).toEqual(["home", "settings"])
    expect(result.coverage.uncoveredVisuals[0]?.reason).toContain("current")
    expect(result.coverage.uncoveredVisuals[1]?.reason).toContain("baseline")
  })

  test("matching artifacts are checked and clean", () => {
    const snapshots: VisualSnapshot[] = [
      {
        id: "home",
        path: "shots/home.png",
        baseline: { digest: "same", pixels: new Uint8Array([1, 2, 3, 255]) },
        current: { digest: "same", pixels: new Uint8Array([1, 2, 3, 255]) },
      },
    ]
    const result = detect({ files: [], snapshots })
    expect(result.findings).toEqual([])
    expect(result.coverage.entries.find((entry) => entry.id === "visual-regression")?.status).toBe("checked")
  })

  test("the pixel threshold accepts noise and rejects a real change", () => {
    const small = compareSnapshots([{ id: "a", path: "a.png", diffRatio: 0.0005, baseline: { digest: "x" }, current: { digest: "y" } }])
    expect(small.findings).toEqual([])
    expect(small.matched).toBe(1)
    const large = compareSnapshots([{ id: "a", path: "a.png", diffRatio: 0.02, baseline: { digest: "x" }, current: { digest: "y" } }])
    expect(large.findings.map((finding) => finding.ruleId)).toEqual([DESIGN_RULE_IDS.visualRegression])
    expect(large.findings[0]?.evidence.some((line) => line.includes("pixel diff"))).toBe(true)
  })
})

describe("registry", () => {
  test("every design rule is registered and none is a shared hard gate", () => {
    const registry = coreRegistry()
    for (const rule of DESIGN_RULES) {
      const registered = registry.get(rule.language, rule.id)
      expect({ rule: rule.id, registered: registered !== undefined }).toEqual({ rule: rule.id, registered: true })
      expect(registry.get(rule.language, rule.id)?.blocking).toBeUndefined()
    }
  })

  test("every reused asset rule is registered under css", () => {
    const registry = coreRegistry()
    for (const ruleId of Object.values(REUSED_DESIGN_RULE_IDS)) {
      expect({ ruleId, registered: registry.get("css", ruleId) !== undefined }).toEqual({ ruleId, registered: true })
    }
  })
})

describe("report section", () => {
  test("renders zone rows, unchecked zones, attestation and uncovered screenshots", () => {
    const result = detect({
      files: CLEAN,
      snapshots: [{ id: "home", path: "shots/home.png", baseline: { digest: "aaa" } }],
    })
    const text = renderDesignSection(result).join("\n")
    expect(text).toContain("## Design & Styles")
    expect(text).toContain("| zone | status | checks | files | findings |")
    expect(text).toContain("| `tokens` | checked |")
    expect(text).toContain("| `font-performance` | manual |")
    expect(text).toContain("Unchecked zones (not clean):")
    expect(text).toContain("`cascade-layers`")
    expect(text).toContain("Attestation required (manual, not auto-checked):")
    expect(text).toContain("Screenshots without an artifact (unchecked, not clean):")
    expect(text).toContain("`home`")
    expect(text).toContain("Blocking (clean-corpus FP=0, proven by tests):")
  })

  test("a missing run is stated, never omitted", () => {
    expect(renderDesignSection(undefined).join("\n")).toContain("Not run")
  })
})

describe("parser and determinism", () => {
  test("braces inside strings and comments do not move block boundaries", () => {
    const parsed = parseCssFile({
      path: "a.css",
      source: '.a { content: "}"; /* } */ color: red; }\n.b { color: blue; }',
    })
    expect(parsed.rules.map((rule) => rule.selector)).toEqual([".a", ".b"])
    expect(parsed.rules[0]?.declarations.map((declaration) => declaration.property)).toEqual(["content", "color"])
  })

  test("nested media and SCSS nesting flatten to a combined selector", () => {
    const parsed = parseCssFile({
      path: "a.scss",
      source: ".a { color: red; &:hover { color: blue; } @media (min-width: 600px) { color: green; } }",
    })
    const selectors = parsed.rules.map((rule) => rule.selector)
    expect(selectors).toContain(".a")
    expect(selectors).toContain(".a:hover")
    expect(parsed.rules.some((rule) => rule.atRules.some((atRule) => atRule.includes("min-width: 600px")))).toBe(true)
  })

  test("two runs and two input orders produce the same findings", () => {
    const forward = detect({ files: CLEAN })
    const reversed = detect({ files: [...CLEAN].reverse() })
    expect(reversed.findings).toEqual(forward.findings)
    expect(detect({ files: CLEAN }).findings).toEqual(forward.findings)
  })
})

/** Materialise a source map as a temporary tree; the caller removes it. */
function tree(record: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-design-"))
  for (const [path, source] of Object.entries(record)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, source)
  }
  return root
}

describe("filesystem runner", () => {
  test("reads stylesheets and markup and proves a defect", () => {
    const root = tree({
      "src/tokens.css": ":root { --color-text: #111111; --space-4: 16px; }",
      "src/app.css": ".a { color: var(--color-text); padding: var(--space-4); border-radius: 6px; }",
      "src/index.html": '<div class="a"></div>',
    })
    try {
      const result = runDesignAudit(root)
      expect(result.findings.map((finding) => finding.ruleId)).toContain(DESIGN_RULE_IDS.tokenHardcodedRadius)
      expect(result.findings.every((finding) => finding.path.startsWith("src/"))).toBe(true)
      expect(result.coverage.entries.find((entry) => entry.id === "tokens")?.status).toBe("checked")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a clean tree is clean and still names the zones it could not prove", () => {
    const root = tree({
      "src/tokens.css": [
        ":root {",
        "  --color-bg: #ffffff;",
        "  --color-text: #111111;",
        "  --space-4: 16px;",
        "}",
      ].join("\n"),
      "src/app.css": ".a { background: var(--color-bg); color: var(--color-text); padding: var(--space-4); }",
      "src/index.html": '<div class="a"></div>',
    })
    try {
      const result = runDesignAudit(root)
      expect(result.findings).toEqual([])
      const status = new Map(result.coverage.entries.map((entry) => [entry.id, entry.status]))
      expect(status.get("tokens")).toBe("checked")
      expect(status.get("visual-regression")).toBe("unchecked")
      expect(status.get("font-performance")).toBe("manual")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a fixture stylesheet is excluded by the shared scope policy, not counted as a defect", () => {
    const root = tree({
      "src/app.css": ".a { color: #111111; }",
      "test/fixtures/bad.css": ".bad { border-radius: 6px; }",
      "src/index.html": '<div class="a"></div>',
    })
    try {
      const result = runDesignAudit(root)
      expect(result.findings.some((finding) => finding.ruleId === DESIGN_RULE_IDS.tokenHardcodedRadius)).toBe(false)
      expect(result.excluded?.map((entry) => entry.reason)).toContain("fixture")
      expect(result.excluded?.[0]?.examples).toContain("test/fixtures/bad.css")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an oversized stylesheet is named as unread instead of a silent clean", () => {
    const root = tree({ "src/index.html": '<div class="a"></div>' })
    try {
      writeFileSync(join(root, "src/huge.css"), "x".repeat(2_000_001))
      const result = runDesignAudit(root)
      expect(result.unread?.map((entry) => entry.reason)).toContain("too-large")
      expect(result.unread?.[0]?.examples).toContain("src/huge.css")
      expect(result.coverage.entries.find((entry) => entry.id === "tokens")?.status).toBe("empty")
      const text = renderDesignSection(result).join("\n")
      expect(text).toContain("Stylesheets not read (unchecked, not clean):")
      expect(text).toContain("src/huge.css")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("workflow wiring", () => {
  test("the design pass runs only when the workflow asks for it", async () => {
    const root = tree({
      "src/app.css": ".a { border-radius: 6px; }",
      "src/index.html": '<div class="a"></div>',
    })
    try {
      const off = await runAuditWorkflow({ root, mode: "full", seenPath: null, cachePath: null, precision: false })
      expect(off.design).toBeUndefined()
      const on = await runAuditWorkflow({
        root,
        mode: "full",
        seenPath: null,
        cachePath: null,
        precision: false,
        design: true,
      })
      expect(on.design?.findings.map((finding) => finding.ruleId)).toContain(DESIGN_RULE_IDS.tokenHardcodedRadius)
      expect(on.design?.coverage.entries.length).toBe(DESIGN_ZONES.length)
      // A design finding is a section fact, not a merge-gate finding.
      expect(on.findings.some((finding) => finding.ruleId === DESIGN_RULE_IDS.tokenHardcodedRadius)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
