import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  UI_CATEGORIES,
  UI_MANUAL_CONTROLS,
  UI_RULE_DESCRIPTORS,
  UI_RULE_IDS,
  UI_RULES,
  UI_SECTION_HEADING,
  UI_SEMANTIC_CLASSES,
  analyzeScreenshots,
  analyzeUiFiles,
  analyzeUiSemantics,
  commentSpans,
  contrastRatio,
  discoverUiScreenshots,
  findTags,
  lineOf,
  maskComments,
  parseAttributes,
  parseColor,
  parseUiAttestationText,
  parseUiAttestations,
  renderUiSection,
  renderUiSemanticSection,
  runUiAudit,
  unterminatedComment,
  type UiFile,
  type UiResult,
} from "../../../../src/nocowboy/audit/ui"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"
import { runFull } from "../../../../src/cli/cmd/audit"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-ui-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function toFiles(files: Record<string, string>): UiFile[] {
  return Object.entries(files).map(([path, source]) => ({ path, source }))
}

const RULE_ORDER = new Map(UI_RULES.map((rule, index) => [rule.id, index]))

function ruleIds(files: Record<string, string>): string[] {
  return [...new Set(analyzeUiFiles(toFiles(files)).findings.map((finding) => finding.ruleId))].sort(
    (left, right) => (RULE_ORDER.get(left) ?? 0) - (RULE_ORDER.get(right) ?? 0),
  )
}

// ---------------------------------------------------------------------------
// Catalog and clean corpus: the false-positive proof.
// ---------------------------------------------------------------------------

const CLEAN_COMPONENT = `export function ProfileForm() {
  const { error, invalid, isPending } = useProfile()
  return (
    <main id="main">
      <a href="#main" className="skip-link">{t("skip")}</a>
      <header><nav><a href="/">{t("home")}</a></nav></header>
      <h1>{t("title")}</h1>
      <form onSubmit={handleSubmit} aria-label={t("form")}>
        <label htmlFor="email">{t("email")}</label>
        <input id="email" name="email" type="email" autoComplete="email" aria-describedby="email-error" aria-invalid={invalid} />
        <p id="email-error" role="alert">{error}</p>
        <img src="/logo.png" alt="" aria-hidden="true" />
        <button type="submit" disabled={isPending}>{t("save")}</button>
      </form>
    </main>
  )
}
`

const CLEAN_STATE_COMPONENT = `export function ItemList() {
  const { data, isLoading, error, refetch } = useQuery(key, fetchItems)
  if (typeof navigator !== "undefined" && !navigator.onLine) return <p>{t("offline")}</p>
  if (isLoading) return <Spinner aria-label={t("loading")} />
  if (error) return <button onClick={() => refetch()}>{t("retry")}</button>
  if (data.length === 0) return <p>{t("empty")}</p>
  return <ul>{data.map((item) => <li key={item.id}>{item.name}</li>)}</ul>
}
`

const CLEAN_DIALOG = `export function Modal() {
  const ref = useRef<HTMLElement | null>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  useFocusTrap(ref)
  const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close() }
  return <div role="dialog" aria-modal="true" ref={ref} onKeyDown={onKeyDown}>{t("title")}</div>
}
`

const CLEAN_STYLES = `:root { --fg: #111111; --bg: #ffffff; }
.card { color: #111111; background-color: #ffffff; }
.button { min-width: 44px; min-height: 44px; padding-inline: 12px; }
:focus-visible { outline: 2px solid #005fcc; }
.app-shell { max-width: 100%; width: 100%; }
.bottom-bar { position: fixed; bottom: 0; padding-bottom: env(safe-area-inset-bottom); }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
`

const CLEAN_HTML = `<!doctype html>
<html lang="en" dir="ltr">
<head><title>App</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><a href="#main" aria-label="Skip"></a><main id="main"><h1></h1></main></body>
</html>
`

const CLEAN_MANIFEST = `{"name":"App","orientation":"any","display":"standalone"}`

// Commented-out source is not rendered: it must not reach any rule. These
// cases are the FP gate for comment masking — a regression here means a
// blocking-eligible rule fires on code nobody sees.
const COMMENTED_MARKUP = `<!-- <input tabindex="5"> -->
<!-- <img src="legacy.png" /> -->
`
const COMMENTED_COMPONENT = `{/* <img src="legacy.png" /> */}
{ /* <input tabindex="5" /> */ }
{/* <button onClick={() => deleteUser(id)}>Delete</button> */}
`
const COMMENTED_STYLES = `/* .legacy { color: #999999; background-color: #ffffff; outline: none; } */
/* .legacy-bar { position: fixed; bottom: 0; margin-left: 8px; } */
`

const CLEAN_CORPUS: readonly { id: string; files: Record<string, string> }[] = [
  { id: "clean-component", files: { "src/ProfileForm.tsx": CLEAN_COMPONENT } },
  { id: "clean-states", files: { "src/ItemList.tsx": CLEAN_STATE_COMPONENT } },
  { id: "clean-dialog", files: { "src/Modal.tsx": CLEAN_DIALOG } },
  { id: "clean-styles", files: { "src/styles.css": CLEAN_STYLES } },
  { id: "clean-html", files: { "public/index.html": CLEAN_HTML } },
  { id: "clean-manifest", files: { "public/manifest.webmanifest": CLEAN_MANIFEST } },
  { id: "clean-commented-markup", files: { "public/legacy.html": COMMENTED_MARKUP } },
  { id: "clean-commented-component", files: { "src/Legacy.tsx": COMMENTED_COMPONENT } },
  { id: "clean-commented-styles", files: { "src/legacy.css": COMMENTED_STYLES } },
]

describe("catalog", () => {
  test("every category names a check or a manual control", () => {
    for (const category of UI_CATEGORIES) {
      expect(category.checks.length + category.manual.length).toBeGreaterThan(0)
      expect(category.wcag.trim()).not.toBe("")
    }
  })

  test("every check resolves to a rule and a registry descriptor", () => {
    const registry = coreRegistry()
    const ids = new Set(UI_RULES.map((rule) => rule.id))
    for (const category of UI_CATEGORIES) {
      for (const id of category.checks) expect({ id, known: ids.has(id) }).toEqual({ id, known: true })
    }
    for (const rule of UI_RULES) {
      expect(rule.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(rule.wcag.trim()).not.toBe("")
      expect(registry.get("any", rule.id)).toBeDefined()
    }
    expect(UI_RULE_DESCRIPTORS.length).toBe(UI_RULES.length)
  })

  test("semantic classes map to semantic rules", () => {
    const semanticRules = new Set(UI_RULES.filter((rule) => rule.detector === "semantic").map((rule) => rule.id))
    for (const entry of UI_SEMANTIC_CLASSES) expect(semanticRules.has(entry.ruleId)).toBe(true)
  })

  test("every manual control belongs to exactly one category", () => {
    const byId = new Map(UI_MANUAL_CONTROLS.map((control) => [control.id, control]))
    for (const category of UI_CATEGORIES) {
      for (const id of category.manual) {
        expect({ id, exists: byId.has(id) }).toEqual({ id, exists: true })
      }
    }
  })

  test("blocking rules are a subset of deterministic rules with a WCAG criterion", () => {
    const blocking = UI_RULES.filter((rule) => rule.blockingEligible)
    expect(blocking.length).toBeGreaterThan(0)
    for (const rule of blocking) {
      expect(rule.detector).toBe("deterministic")
      expect(rule.wcag.startsWith("WCAG")).toBe(true)
    }
  })
})

describe("clean corpus", () => {
  for (const corpusCase of CLEAN_CORPUS) {
    test(`${corpusCase.id}: no finding`, () => {
      const findings = analyzeUiFiles(toFiles(corpusCase.files)).findings
      const dirty = findings.map((finding) => `${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
      expect(dirty).toEqual([])
    })
  }
})

// ---------------------------------------------------------------------------
// Tag scanner: the lexical base every detector rests on. A truncation here
// would silently create false negatives in every rule, so it is tested alone.
// ---------------------------------------------------------------------------

describe("tag scanner", () => {
  test("a `>` inside a quoted attribute does not end the tag", () => {
    const source = `<div title="a > b">\n  <img src="x.png" />\n</div>\n`
    const tags = findTags(source)
    expect(tags.map((tag) => tag.name)).toEqual(["div", "img"])
    expect(tags[0]?.text).toBe(`<div title="a > b">`)
    expect(tags[1]?.line).toBe(2)
  })

  test("a `{}` expression containing `>` does not end the tag", () => {
    const source = `<div onClick={() => (a > b)} className={styles.card}>\n<span />\n`
    const tags = findTags(source)
    expect(tags.map((tag) => tag.name)).toEqual(["div", "span"])
    expect(tags[0]?.text).toBe(`<div onClick={() => (a > b)} className={styles.card}>`)
    expect(parseAttributes(tags[0]!.text).attrs.get("classname")).toBe("styles.card")
  })

  test("self-closing tags are marked and a multi-line tag keeps its start line", () => {
    const source = `<div\n  className="x"\n>\n<img src="x" />\n<br/>\n`
    expect(findTags(source).map((tag) => [tag.name, tag.line, tag.selfClosing])).toEqual([
      ["div", 1, false],
      ["img", 4, true],
      ["br", 5, true],
    ])
  })

  test("an unclosed tag at the end of the file yields no tag instead of a truncated one", () => {
    expect(findTags(`<div class="x"`)).toEqual([])
  })

  test("HTML comments are not live markup", () => {
    const source = `<!-- <img src="a.png" /> -->\n<img src="b.png" />\n`
    const tags = findTags(source)
    expect(tags.map((tag) => tag.name)).toEqual(["img"])
    expect(tags[0]?.line).toBe(2)
  })

  test("an HTML comment does not nest: the first terminator closes it", () => {
    const tags = findTags(`<!-- <!-- inner --> <img src="d.png" />\n`)
    expect(tags.map((tag) => tag.name)).toEqual(["img"])
    expect(tags[0]?.line).toBe(1)
  })

  test("JSX comment expressions are not live markup, including a spaced brace", () => {
    const source = `{/* <img src="a.png" /> */}\n{ /* <img src="b.png" /> */ }\n<img src="c.png" />\n`
    const tags = findTags(source)
    expect(tags.map((tag) => tag.name)).toEqual(["img"])
    expect(tags[0]?.line).toBe(3)
  })

  test("comment spans are reported closed for both dialects", () => {
    expect(commentSpans(`<a /><!-- x -->{/* y */}`).map((span) => span.closed)).toEqual([true, true])
    expect(commentSpans(`<a /><!-- open`).map((span) => span.closed)).toEqual([false])
  })

  test("an unterminated comment stops the scan and is named, never swallowed silently", () => {
    const source = `<!-- <img src="a.png" />\n<img src="b.png" />\n`
    expect(findTags(source)).toEqual([])
    const span = unterminatedComment(source)
    expect(span?.closed).toBe(false)
    expect(lineOf(source, span!.start)).toBe(1)

    const result = analyzeUiFiles([{ path: "public/index.html", source }])
    expect(result.findings).toEqual([])
    const zone = result.unchecked.find((entry) => entry.id === "comment:public/index.html")
    expect(zone?.reason).toContain("unterminated comment from line 1")
  })

  test("commented-out markup produces no detector finding", () => {
    expect(ruleIds({ "public/commented.html": `<!-- <img src="a.png" /> -->\n` })).toEqual([])
    expect(ruleIds({ "src/Commented.tsx": `{/* <img src="a.png" /> */}\n` })).toEqual([])
  })

  test("the names allow-list ignores a generic type parameter", () => {
    expect(findTags(`<T>(value: T)`, new Set(["img"]))).toEqual([])
    expect(findTags(`<img src="x" />`, new Set(["img"])).map((tag) => tag.name)).toEqual(["img"])
  })
})

// ---------------------------------------------------------------------------
// Comment masking: every lexical reader sees comment regions as spaces. A
// raw-regex reader that skips this would fire a confirmed rule on code that is
// not rendered (HTML/JSX) or not applied (CSS).
// ---------------------------------------------------------------------------

describe("comment masking", () => {
  test("a commented-out CSS rule produces no contrast finding", () => {
    expect(ruleIds({ "src/styles.css": `/* .low { color:#999999; background-color:#ffffff; } */\n` })).toEqual([])
  })

  test("commented-out markup produces no blocking-eligible finding", () => {
    expect(ruleIds({ "src/Page.html": `<!-- <input tabindex="5"> -->\n` })).toEqual([])
    expect(ruleIds({ "src/Widget.tsx": `{ /* <input tabindex="5" /> */ }\n` })).toEqual([])
    expect(ruleIds({ "src/Delete.tsx": `{/* <button onClick={() => deleteUser(id)}>Delete</button> */}\n` })).toEqual([])
  })

  test("state, form and responsive markers inside comments do not count", () => {
    expect(
      ruleIds({
        "src/List.tsx": `{/* const { data } = useQuery(key, fetchList); return <ul>{data.map((x) => <li key={x.id}>{x.name}</li>)}</ul> */}\n`,
      }),
    ).toEqual([])
    expect(ruleIds({ "src/Legacy.html": `<!-- <input type="email" name="email"> -->\n` })).toEqual([])
    expect(ruleIds({ "src/legacy.html": `<!-- <meta name="viewport" content="user-scalable=no"> -->\n` })).toEqual([])
  })

  test("the same rules fire on live markup and live styles (positive control)", () => {
    expect(ruleIds({ "src/Page.html": `<input tabindex="5">\n` })).toContain(UI_RULE_IDS.positiveTabindex)
    expect(ruleIds({ "src/styles.css": `.low { color:#999999; background-color:#ffffff; }\n` })).toContain(
      UI_RULE_IDS.contrastInsufficient,
    )
  })

  test("tag-level regex readers skip comments too", () => {
    expect(ruleIds({ "src/Copy.tsx": `{/* <p>Save your changes</p> */}\n` })).toEqual([])
    expect(ruleIds({ "src/Copy.tsx": `<p>Save your changes</p>\n` })).toContain(UI_RULE_IDS.hardcodedString)
  })

  test("masking keeps the source length and its newlines", () => {
    const source = `/* a\n b */\n<img src="x.png" />`
    const masked = maskComments(source)
    expect(masked.length).toBe(source.length)
    expect(masked.split("\n").length).toBe(source.split("\n").length)
    expect(masked).not.toContain("/*")
    expect(masked).toContain(`<img src="x.png" />`)
  })

  test("a finding after a multi-line comment block keeps its real line", () => {
    const css = [
      "/*",
      " .a { color:#999; background:#fff }",
      " .b { outline: none; }",
      "*/",
      ".low { color:#999999; background-color:#ffffff; }",
      "",
    ].join("\n")
    const findings = analyzeUiFiles([{ path: "src/styles.css", source: css }]).findings.filter(
      (finding) => finding.ruleId === UI_RULE_IDS.contrastInsufficient,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.line).toBe(5)
    expect(findings[0]?.evidence[0]).toMatch(/^src\/styles\.css:5 /)

    const markup = ["<!--", ` <img src="a.png" />`, "-->", `<img src="b.png" />`, ""].join("\n")
    const images = analyzeUiFiles([{ path: "src/Page.html", source: markup }]).findings.filter(
      (finding) => finding.ruleId === UI_RULE_IDS.imgAltMissing,
    )
    expect(images).toHaveLength(1)
    expect(images[0]?.line).toBe(4)
  })

  test("an unterminated CSS comment stops the scan and names the file", () => {
    const source = `/* .low { color:#999999; background-color:#ffffff; }\n.later { color:#999999; background-color:#ffffff; }\n`
    const result = analyzeUiFiles([{ path: "src/styles.css", source }])
    expect(result.findings).toEqual([])
    const zone = result.unchecked.find((entry) => entry.id === "comment:src/styles.css")
    expect(zone?.reason).toContain("unterminated comment from line 1")
  })
})

// ---------------------------------------------------------------------------
// Accessibility.
// ---------------------------------------------------------------------------

describe("accessibility detectors", () => {
  test("missing and redundant image alternatives are distinct rules", () => {
    expect(
      ruleIds({
        "src/Image.tsx": `<img src="a.png" />\n<img src="b.png" alt="image" />\n<img src="c.png" alt="A red bicycle" />\n`,
      }),
    ).toEqual([UI_RULE_IDS.imgAltMissing, UI_RULE_IDS.imgAltRedundant])
  })

  test("a spread suppresses the missing-alt claim", () => {
    expect(ruleIds({ "src/Image.tsx": `<img src="a.png" {...props} />\n` })).toEqual([])
  })

  test("a form control without a name is caught, a labelled one is not", () => {
    expect(
      ruleIds({
        "src/Form.tsx": `<input type="text" name="email" autoComplete="email" />\n<label htmlFor="ok">Name</label>\n<input id="ok" autoComplete="name" />\n`,
      }),
    ).toEqual([UI_RULE_IDS.formControlLabelMissing])
  })

  test("ARIA name, role and focusability rules are narrow", () => {
    expect(
      ruleIds({
        "src/Aria.tsx": [
          `<span aria-label="">x</span>`,
          `<div role="buton" tabIndex={2} onClick={() => go()} onKeyDown={() => go()} />`,
          `<div aria-hidden="true" tabIndex={0} />`,
          `<div role="button" tabIndex={0} onClick={() => go()} onKeyDown={() => go()} />`,
        ].join("\n"),
      }),
    ).toEqual([UI_RULE_IDS.ariaLabelEmpty, UI_RULE_IDS.ariaRoleInvalid, UI_RULE_IDS.ariaHiddenFocusable, UI_RULE_IDS.positiveTabindex])
  })

  test("heading rank, table header and skip link are structural", () => {
    expect(
      ruleIds({
        "src/Page.tsx": `<main><h1></h1><h3></h3><table><tr><td>1</td></tr></table><nav></nav></main>\n`,
      }),
    ).toEqual([UI_RULE_IDS.headingOrder, UI_RULE_IDS.tableHeaderMissing, UI_RULE_IDS.skipLinkMissing])
  })

  test("icon-only buttons need a name", () => {
    expect(
      ruleIds({
        "src/IconButton.tsx": `<button><svg /></button>\n<button aria-label="Close"><svg /></button>\n<button><Icon /></button>\n`,
      }),
    ).toEqual([UI_RULE_IDS.iconButtonNoLabel])
  })

  test("focus, motion, contrast, touch, safe area and fixed width are measured", () => {
    expect(
      ruleIds({
        "src/styles.css": [
          ".x { outline: none; }",
          ".low { color: #999999; background-color: #ffffff; }",
          "@keyframes spin { from { opacity: 0 } to { opacity: 1 } }",
          ".btn { width: 16px; }",
          ".bottom { position: fixed; bottom: 0; }",
          ".shell { width: 1200px; }",
        ].join("\n"),
      }),
    ).toEqual([
      UI_RULE_IDS.contrastInsufficient,
      UI_RULE_IDS.focusOutlineRemoved,
      UI_RULE_IDS.reducedMotionMissing,
      UI_RULE_IDS.touchTargetSmall,
      UI_RULE_IDS.safeAreaMissing,
      UI_RULE_IDS.fixedWidthOverflow,
    ])
  })
})

describe("contrast math", () => {
  test("black on white is 21:1 and the same colour is 1:1", () => {
    expect(contrastRatio(parseColor("#000")!, parseColor("white")!)).toBeCloseTo(21, 5)
    expect(contrastRatio(parseColor("#777")!, parseColor("#777")!)).toBeCloseTo(1, 5)
  })

  test("rgb() and alpha are handled honestly", () => {
    expect(parseColor("rgb(255, 255, 255)")).toEqual({ r: 255, g: 255, b: 255 })
    expect(parseColor("rgba(0, 0, 0, 0.5)")).toBeUndefined()
    expect(parseColor("var(--fg)")).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Keyboard.
// ---------------------------------------------------------------------------

describe("keyboard detectors", () => {
  test("a clickable container without a role or key handler is a barrier", () => {
    expect(
      ruleIds({
        "src/Click.tsx": [
          `<div onClick={() => open()}></div>`,
          `<div role="button" onClick={() => open()}></div>`,
          `<div role="button" onClick={() => open()} onKeyDown={() => open()}></div>`,
        ].join("\n"),
      }),
    ).toEqual([UI_RULE_IDS.interactiveNoRole, UI_RULE_IDS.clickNoKeyboard])
  })

  test("a dialog without trap, Escape or focus return is reported", () => {
    expect(
      ruleIds({
        "src/Dialog.tsx": `<div role="dialog" aria-modal="true">{t("title")}</div>\n`,
      }),
    ).toEqual([UI_RULE_IDS.dialogNoFocusTrap, UI_RULE_IDS.dialogNoEscape, UI_RULE_IDS.dialogNoFocusReturn])
  })
})

// ---------------------------------------------------------------------------
// States, forms, dangerous actions.
// ---------------------------------------------------------------------------

describe("state detectors", () => {
  test("async data without loading/error/empty is reported", () => {
    expect(
      ruleIds({
        "src/List.tsx": `export function List() { const { data } = useQuery(k, fetchList); return <ul>{data.map((x) => <li key={x.id}>{x.name}</li>)}</ul> }\n`,
      }),
    ).toEqual([UI_RULE_IDS.asyncStateMissing, UI_RULE_IDS.emptyStateMissing, UI_RULE_IDS.offlineNotHandled])
  })

  test("a blank loading screen and an error without retry are reported", () => {
    expect(
      ruleIds({
        "src/List.tsx": `export function List() { const { data, isLoading, error } = useQuery(k, fetchList); if (isLoading) return null; if (error) return <p>{error.message}</p>; return <p>{data.length === 0 ? "none" : data.length}</p> }\n`,
      }),
    ).toEqual([
      UI_RULE_IDS.loadingBlankScreen,
      UI_RULE_IDS.errorStateNoRetry,
      UI_RULE_IDS.offlineNotHandled,
    ])
  })

  test("permission and partial states are reported separately", () => {
    expect(
      ruleIds({
        "src/Editor.tsx": `export function Editor() { const canEdit = usePermission("edit"); if (!canEdit) return null; return <p>{t("editor")}</p> }\n`,
      }),
    ).toEqual([UI_RULE_IDS.permissionDeniedNotHandled])
    expect(
      ruleIds({
        "src/Feed.tsx": `export function Feed() { const { data, hasNextPage, loadMore } = useInfiniteQuery(k); return <button onClick={loadMore}>{hasNextPage ? "more" : "end"}</button> }\n`,
      }),
    ).toContain(UI_RULE_IDS.partialStateMissing)
  })
})

describe("form detectors", () => {
  test("autocomplete, label target, error association and submit guards are checked", () => {
    expect(
      ruleIds({
        "src/Form.tsx": [
          `<form onSubmit={save}>`,
          `<label htmlFor="nope">Email</label>`,
          `<input id="email" type="email" name="email" aria-label="Email" />`,
          `<p>{error}</p>`,
          `<button type="submit">Save</button>`,
          `</form>`,
        ].join("\n"),
      }),
    ).toEqual([
      UI_RULE_IDS.errorIdentificationMissing,
      UI_RULE_IDS.autocompleteMissing,
      UI_RULE_IDS.labelForMismatch,
      UI_RULE_IDS.formDoubleSubmit,
    ])
  })
})

describe("dangerous-action detectors", () => {
  test("delete needs confirm, undo and destructive styling", () => {
    expect(
      ruleIds({
        "src/Delete.tsx": `<button onClick={() => deleteUser(id)}>{t("delete")}</button>\n`,
      }),
    ).toEqual([
      UI_RULE_IDS.destructiveNoConfirm,
      UI_RULE_IDS.destructiveNoUndo,
      UI_RULE_IDS.destructiveStylingMissing,
    ])
  })

  test("a styled delete inside a confirmation dialog is clean", () => {
    expect(
      ruleIds({
        "src/Delete.tsx": `<button className="danger" onClick={() => deleteUser(id)}>{t("delete")}</button>\n<ConfirmDialog open={open} onConfirm={confirmDelete} />\n<p>{t("undo")}</p>\n`,
      }),
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Responsive, i18n and RTL.
// ---------------------------------------------------------------------------

describe("responsive detectors", () => {
  test("zoom is disabled and a viewport is missing", () => {
    expect(
      ruleIds({
        "public/zoom.html": `<html><head><meta name="viewport" content="width=device-width, user-scalable=no"></head><body></body></html>\n`,
        "public/plain.html": `<html><head></head><body></body></html>\n`,
      }),
    ).toEqual([UI_RULE_IDS.viewportZoomDisabled, UI_RULE_IDS.viewportMissing, UI_RULE_IDS.rtlDirectionMissing])
  })

  test("the zoom finding anchors the viewport content line, not the first name= in the file", () => {
    const source = [
      "<!doctype html>",
      "<html>",
      "<head>",
      `<meta name="description" content="app">`,
      "<meta",
      `  name="viewport"`,
      `  content="width=device-width, user-scalable=no"`,
      ">",
      "</head>",
      "</html>",
    ].join("\n")
    const findings = analyzeUiFiles([{ path: "public/zoom.html", source }]).findings.filter(
      (finding) => finding.ruleId === UI_RULE_IDS.viewportZoomDisabled,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.line).toBe(7)
    expect(findings[0]?.evidence[0]).toMatch(/^public\/zoom\.html:7 /)
  })

  test("a locked orientation is a WCAG issue", () => {
    expect(ruleIds({ "public/manifest.webmanifest": `{"orientation":"portrait"}` })).toEqual([
      UI_RULE_IDS.orientationLocked,
    ])
  })
})

describe("i18n and RTL detectors", () => {
  test("hardcoded copy, plurals, dates and numbers are reported", () => {
    expect(
      ruleIds({
        "src/Copy.tsx": [
          `<p>Save your changes</p>`,
          `<p>{count} items</p>`,
          `<p>{new Date().toLocaleDateString("en-US")}</p>`,
          `<p>${"$"}{price.toFixed(2)}</p>`,
        ].join("\n"),
      }),
    ).toEqual([
      UI_RULE_IDS.hardcodedString,
      UI_RULE_IDS.pluralMissing,
      UI_RULE_IDS.hardcodedDateLocale,
      UI_RULE_IDS.hardcodedNumberFormat,
    ])
  })

  test("physical direction properties and nowrap text break RTL and long translations", () => {
    expect(
      ruleIds({
        "src/direction.css": `.button { margin-left: 8px; text-align: left; white-space: nowrap; }\n`,
      }),
    ).toEqual([UI_RULE_IDS.rtlPhysicalProperty, UI_RULE_IDS.textOverflowRisk])
  })

  test("a document without dir is reported", () => {
    expect(ruleIds({ "src/Layout.tsx": `<html lang="en">{t("app")}</html>\n` })).toEqual([
      UI_RULE_IDS.rtlDirectionMissing,
    ])
  })
})

// ---------------------------------------------------------------------------
// Screenshots: an artifact or an explicit unchecked, never a silent clean.
// ---------------------------------------------------------------------------

describe("state screenshots", () => {
  test("every state without an artifact is unchecked with a reason", () => {
    const statuses = analyzeScreenshots([])
    expect(statuses.map((entry) => entry.status)).toEqual(["unchecked", "unchecked", "unchecked"])
    for (const entry of statuses) expect(entry.reason).toContain("no screenshot artifact")
  })

  test("an attached artifact is reported and a missing file is unchecked", () => {
    const statuses = analyzeScreenshots(
      [
        { state: "loading", path: "docs/audit/ui-screenshots/loading.png" },
        { state: "empty", path: "docs/audit/ui-screenshots/empty.png" },
      ],
      (path) => path.endsWith("loading.png"),
    )
    expect(statuses.find((entry) => entry.state === "loading")?.status).toBe("attached")
    expect(statuses.find((entry) => entry.state === "empty")?.status).toBe("unchecked")
    expect(statuses.find((entry) => entry.state === "empty")?.reason).toContain("not found")
  })

  test("discovery reads the conventional directory only", () => {
    const root = project({
      "docs/audit/ui-screenshots/loading.png": "png",
      "docs/audit/ui-screenshots/error-checkout.png": "png",
      "docs/audit/ui-screenshots/notes.txt": "text",
    })
    const artifacts = discoverUiScreenshots(root)
    expect(artifacts.map((entry) => `${entry.state} ${entry.path}`).sort()).toEqual([
      "error docs/audit/ui-screenshots/error-checkout.png",
      "loading docs/audit/ui-screenshots/loading.png",
    ])
  })
})

describe("scanner coverage", () => {
  test("a kind with no file is unchecked, never a clean pass", () => {
    const result = analyzeUiFiles(toFiles({ "src/Component.tsx": CLEAN_COMPONENT }))
    const css = result.checks.find((check) => check.ruleId === UI_RULE_IDS.contrastInsufficient)
    expect(css?.status).toBe("empty")
    expect(css?.reason).toBeUndefined()
    const i18n = result.categories.find((category) => category.id === "i18n")
    expect(i18n?.status).toBe("checked")
  })

  test("a tree with no styles or documents leaves responsive unchecked with a reason", () => {
    const result = analyzeUiFiles(toFiles({ "src/Component.tsx": CLEAN_COMPONENT }))
    const responsive = result.categories.find((category) => category.id === "responsive")
    expect(responsive?.status).toBe("unchecked")
    expect(responsive?.reason).toContain("no file of the required kind")
    expect(result.unchecked.some((zone) => zone.id === UI_RULE_IDS.contrastInsufficient)).toBe(true)
  })

  test("findings from one rule in one file dedupe to one stable id", () => {
    const result = analyzeUiFiles(
      toFiles({ "src/Copy.tsx": `<p>Save your changes</p>\n<p>Delete your account</p>\n` }),
    )
    const hardcoded = result.findings.filter((finding) => finding.ruleId === UI_RULE_IDS.hardcodedString)
    expect(hardcoded).toHaveLength(1)
    expect(hardcoded[0]!.evidence.length).toBeGreaterThanOrEqual(2)
  })

  test("attested controls flip to checked and malformed attestations are rejected", () => {
    const result = analyzeUiFiles([], {
      attestations: [
        { controlId: "screen-reader-walkthrough", witness: "QA", date: "2026-11-01", reference: "run #7" },
        { controlId: "screen-reader-walkthrough", witness: "QA", date: "2026-11-01", reference: "run #8" },
        { controlId: "keyboard-only-walkthrough", witness: "QA", date: "2999-01-01", reference: "x" },
        { controlId: "not-a-control", witness: "QA", date: "2026-11-01", reference: "x" },
      ],
    })
    expect(result.controls.find((control) => control.id === "screen-reader-walkthrough")?.status).toBe("checked")
    expect(result.controls.find((control) => control.id === "keyboard-only-walkthrough")?.status).toBe("unchecked")
    expect(result.rejectedAttestations).toHaveLength(3)
    expect(() => parseUiAttestations({})).toThrow(/array/)
    expect(() => parseUiAttestationText("{")).toThrow(/not valid JSON/)
  })

  test("every finding is a contract-valid AuditFinding with file:line evidence", () => {
    const result = analyzeUiFiles(
      toFiles({ "src/Page.tsx": `<img src="x.png" />\n<main><h1></h1><h3></h3></main>\n` }),
    )
    expect(result.findings.length).toBeGreaterThan(0)
    for (const finding of result.findings) {
      expect(finding.id.startsWith("af_")).toBe(true)
      expect(finding.evidence[0]).toMatch(new RegExp(`^${finding.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${finding.line} `))
      expect(finding.repro.trim()).not.toBe("")
    }
  })
})

// ---------------------------------------------------------------------------
// Semantic pass: the model is injected; tests use a deterministic fake.
// ---------------------------------------------------------------------------

describe("semantic pass", () => {
  const files = [{ path: "src/Empty.tsx", source: `<p>{t("nothing")}</p>\n` }]

  test("a valid claim becomes a hypothesis finding in its class", async () => {
    const result = await analyzeUiSemantics(files, {
      analyze: async () => [
        {
          claim: "the empty state says nothing and offers no next action",
          file: "src/Empty.tsx",
          line: 1,
          evidence: ["renders only an illustration and no action"],
          repro: "open /list with no items",
          confidence: "hypothesis",
          class: "state-flow",
        },
      ],
    })
    expect(result.status).toBe("findings")
    expect(result.checked).toBe(true)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]!.ruleId).toBe(UI_RULE_IDS.stateFlowGap)
    expect(result.findings[0]!.detector).toBe("semantic")
    expect(result.findings[0]!.confidence).toBe("hypothesis")
  })

  test("a claim without evidence or with an unknown class is rejected", async () => {
    const result = await analyzeUiSemantics(files, {
      analyze: async () => [
        { claim: "vague", file: "src/Empty.tsx", line: 1, repro: "x", confidence: "hypothesis" },
        {
          claim: "vague",
          file: "src/Empty.tsx",
          line: 1,
          evidence: ["x"],
          repro: "x",
          confidence: "hypothesis",
          class: "not-a-class",
        },
      ],
    })
    expect(result.status).toBe("clean")
    expect(result.findings).toEqual([])
    expect(result.rejected).toHaveLength(2)
  })

  test("an empty zone, a failed agent and an invalid payload are unchecked", async () => {
    const empty = await analyzeUiSemantics([], { analyze: async () => [] })
    expect(empty.status).toBe("unchecked")
    expect(empty.reason).toContain("no UI files")

    const failed = await analyzeUiSemantics(files, {
      analyze: async () => {
        throw new Error("provider unavailable")
      },
    })
    expect(failed.status).toBe("unchecked")
    expect(failed.reason).toContain("provider unavailable")

    const invalid = await analyzeUiSemantics(files, { analyze: async () => ({ nope: true }) })
    expect(invalid.status).toBe("unchecked")
    expect(invalid.reason).toContain("no findings array")
  })

  test("the semantic prompt section names every class", () => {
    const text = renderUiSemanticSection().join("\n")
    expect(text).toContain("## UI/UX focus")
    for (const entry of UI_SEMANTIC_CLASSES) expect(text).toContain(`\`${entry.id}\``)
  })
})

// ---------------------------------------------------------------------------
// Report.
// ---------------------------------------------------------------------------

describe("report section", () => {
  function sampleResult(): UiResult {
    return analyzeUiFiles(toFiles({
      "src/Page.tsx": `<img src="x.png" />\n<main><h1></h1><h3></h3><table><tr><td>1</td></tr></table><nav></nav></main>\n`,
      "src/styles.css": `.low { color: #999999; background-color: #ffffff; }\n`,
    }))
  }

  test("renders the headings, finding evidence, screenshots and manual controls", () => {
    const text = renderUiSection(sampleResult()).join("\n")
    expect(text).toContain(UI_SECTION_HEADING)
    expect(text).toContain("## UI/UX and accessibility (WCAG 2.2)")
    expect(text).toContain("### State screenshots (loading / empty / error)")
    expect(text).toContain("### Requires attestation (manual, never auto-clean)")
    expect(text).toContain("`a11y/img-alt-missing`")
    expect(text).toContain("[WCAG 2.2 1.1.1]")
    expect(text).toContain("src/Page.tsx")
    expect(text).toContain("`loading`: [unchecked]")
    expect(text).toContain("screen-reader-walkthrough")
    expect(text).toContain("Blocking (clean-corpus FP=0, proven by tests):")
  })

  test("a missing run is stated, never omitted", () => {
    expect(renderUiSection(undefined).join("\n")).toContain("Not run")
  })

  test("an attached screenshot is printed as evidence", () => {
    const result = analyzeUiFiles([], {
      screenshots: [{ state: "loading", path: "docs/audit/ui-screenshots/loading.png" }],
      screenshotExists: () => true,
    })
    expect(renderUiSection(result).join("\n")).toContain("`loading`: attached — docs/audit/ui-screenshots/loading.png")
  })

  test("the report exposes the semantic status and rejected claims", () => {
    const result = analyzeUiFiles(toFiles({ "src/Empty.tsx": `<p>{t("nothing")}</p>\n` }), {
      semanticResult: {
        status: "clean",
        checked: true,
        reason: "",
        findings: [],
        rejected: [{ claim: {}, problems: ["evidence is missing or empty"] }],
        classes: [],
      },
    })
    const text = renderUiSection(result).join("\n")
    expect(text).toContain("status: clean")
    expect(text).toContain("Rejected claims")
  })
})

// ---------------------------------------------------------------------------
// Integration: the workflow carries the section; the walker reads the tree.
// ---------------------------------------------------------------------------

describe("project walk and workflow", () => {
  test("runUiAudit reads markup, styles and screenshot artifacts", async () => {
    const root = project({
      "src/Page.tsx": `<img src="x.png" />\n`,
      "src/styles.css": `.low { color: #999999; background-color: #ffffff; }\n`,
      "docs/audit/ui-screenshots/loading.png": "png",
    })
    const result = await runUiAudit(root)
    expect(result.findings.map((finding) => finding.ruleId)).toContain(UI_RULE_IDS.imgAltMissing)
    expect(result.findings.map((finding) => finding.ruleId)).toContain(UI_RULE_IDS.contrastInsufficient)
    expect(result.screenshots.find((entry) => entry.state === "loading")?.status).toBe("attached")
    expect(result.screenshots.find((entry) => entry.state === "empty")?.status).toBe("unchecked")
    expect(result.stats.files).toBeGreaterThanOrEqual(2)
  })

  test("a full workflow run exposes the UI section and its semantic result", async () => {
    const root = project({ "src/Page.tsx": `<img src="x.png" />\n<p>Save your changes</p>\n` })
    const workflow = await runAuditWorkflow({
      root,
      mode: "full",
      files: ["src/Page.tsx"],
      includeGraph: false,
      includeLanguagePacks: false,
      seenPath: null,
      precision: false,
      ui: true,
      uiSemanticAgent: {
        analyze: async () => [
          {
            claim: "the page has no primary action",
            file: "src/Page.tsx",
            line: 1,
            evidence: ["only an image and a paragraph"],
            repro: "open /",
            confidence: "hypothesis",
            class: "hierarchy",
          },
        ],
      },
    })
    expect(workflow.ui).toBeDefined()
    expect(workflow.ui?.findings.map((finding) => finding.ruleId)).toContain(UI_RULE_IDS.imgAltMissing)
    expect(workflow.ui?.semantic?.status).toBe("findings")
    expect(workflow.ui?.findings.some((finding) => finding.detector === "semantic")).toBe(true)
    // The UI findings are a separate section, not part of the ratchet stream.
    expect(workflow.findings.some((finding) => finding.ruleId === UI_RULE_IDS.imgAltMissing)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// CLI and report wiring: the domain is reachable outside its own tests.
// ---------------------------------------------------------------------------

describe("CLI and full report wiring", () => {
  function cliProject(attestations: unknown): string {
    return project({
      "packages/opencode/package.json": JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }),
      "src/Page.tsx": `<img src="x.png" />\n`,
      "ui-attestations.json": JSON.stringify(attestations),
    })
  }

  test("--ui-attestations reaches the written report section", async () => {
    const root = cliProject([
      { controlId: "screen-reader-walkthrough", witness: "QA", date: "2026-11-01", reference: "run #7" },
    ])
    const output: string[] = []
    const code = await runFull(
      { root, report: true, date: "2026-11-07", uiAttestations: "ui-attestations.json", audit: false },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(0)
    const markdown = readFileSync(join(root, "docs", "audit", "2026-11-07-project-audit.md"), "utf-8")
    expect(markdown).toContain(UI_SECTION_HEADING)
    expect(markdown).toContain("\`a11y/img-alt-missing\`")
    expect(markdown).toContain("\`screen-reader-walkthrough\` [checked]")
    expect(markdown).toContain("attestation: QA / 2026-11-01 / run #7")
    expect(markdown).toContain("\`loading\`: [unchecked]")
  })

  test("--ui-attestations rejects an impossible date instead of counting it", async () => {
    const root = cliProject([
      { controlId: "screen-reader-walkthrough", witness: "QA", date: "2999-01-01", reference: "x" },
    ])
    const output: string[] = []
    const code = await runFull(
      { root, report: true, date: "2026-11-07", uiAttestations: "ui-attestations.json", audit: false },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(1)
    expect(output.join("")).toContain("future")
  })
})
