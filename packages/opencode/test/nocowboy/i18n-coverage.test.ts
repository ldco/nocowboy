import { describe, expect, test } from "bun:test"
import { readFile } from "fs/promises"
import path from "path"
import { Glob } from "bun"
import { I18n, phrases } from "@tui/context/i18n-catalog"
import { checkCoverage, collectReferences, type SourceFile } from "@tui/context/i18n-coverage"

/**
 * Missing-key detection and orphan-key detection over the real sources.
 *
 * The catalog is typed as `Record<Key, string>`, so a key missing from a
 * dictionary fails the typecheck. What the typecheck cannot see:
 *   - a `t("key")` call that names a key the catalog never declares;
 *   - an untyped key that arrives as data (`questionKey`/`labelKey` from a tool
 *     or a `.ts` prompt fixture);
 *   - a catalog key that no source references any more (dead translations rot).
 *
 * The detector itself is a pure function (`@tui/context/i18n-coverage`), so the
 * negative cases below feed it synthetic sources and prove it fails on a gap
 * instead of trusting a happy path.
 */
const SRC = path.join(import.meta.dir, "../../src")
const CATALOG_FILE = path.join(SRC, "cli/cmd/tui/context/i18n-catalog.ts")
// The detector's own source is regex fragments and documented examples of call
// shapes — not UI. Scanning it would report its own examples as keys.
const DETECTOR_FILE = path.join(SRC, "cli/cmd/tui/context/i18n-coverage.ts")

async function sources(): Promise<SourceFile[]> {
  const files: SourceFile[] = []
  for await (const file of new Glob("**/*.{ts,tsx}").scan({ cwd: SRC, absolute: true })) {
    if (file === CATALOG_FILE || file === DETECTOR_FILE) continue
    files.push({ file: path.relative(SRC, file), text: await readFile(file, "utf-8") })
  }
  return files
}

function catalogs() {
  return { ru: I18n.getStrings("ru") as Record<string, string>, en: I18n.getStrings("en") as Record<string, string> }
}

describe("i18n catalog coverage (real sources)", () => {
  test("every key the sources request exists in both RU and EN", async () => {
    const report = checkCoverage({ files: await sources(), catalogs: catalogs() })
    expect(report.referenced).toBeGreaterThan(200)
    expect(report.missing).toEqual([])
  })

  test("RU and EN define the same key set — no half-translated key", async () => {
    const report = checkCoverage({ files: await sources(), catalogs: catalogs() })
    expect(report.inconsistent).toEqual([])
  })

  test("every catalog key is still used — no orphan translations", async () => {
    const report = checkCoverage({ files: await sources(), catalogs: catalogs() })
    expect(report.orphans).toEqual([])
  })

  test("every catalog key is translated in both languages with a non-empty value", () => {
    const ru = I18n.getStrings("ru")
    const en = I18n.getStrings("en")
    const keys = Object.keys(en) as I18n.Key[]
    expect(keys.length).toBeGreaterThan(200)
    for (const key of keys) {
      expect(typeof ru[key]).toBe("string")
      expect(ru[key].length).toBeGreaterThan(0)
      expect(en[key].length).toBeGreaterThan(0)
    }
  })

  test("settings keys are complete for the rows the screen renders", () => {
    const en = I18n.getStrings("en") as Record<string, string>
    for (const key of [
      "settings.section.providers",
      "settings.section.model",
      "settings.section.agent",
      "settings.section.permissions",
      "settings.section.compaction",
      "settings.section.tools",
      "settings.defaultModel",
      "settings.smallModel",
      "settings.defaultAgent",
      "settings.agentModel",
      "settings.permission.bash",
      "settings.permission.edit",
      "settings.permission.webfetch",
      "settings.permission.websearch",
      "settings.permission.task",
      "settings.permission.external_directory",
    ]) {
      expect(en[key]).toBeTruthy()
    }
  })
})

describe("missing-key detector fails on gaps (negative fixtures)", () => {
  const base = { en: { "known.key": "Known" }, ru: { "known.key": "Известный" } }

  test("reports a t() key absent from every locale", () => {
    const report = checkCoverage({
      files: [{ file: "component.tsx", text: `const label = t("never.added")` }],
      catalogs: base,
    })
    expect(report.missing).toEqual([{ key: "never.added", file: "component.tsx", line: 1, absentIn: ["en", "ru"] }])
  })

  test("reports a key present in only one locale", () => {
    const report = checkCoverage({
      files: [{ file: "component.tsx", text: `t("half.translated")` }],
      catalogs: { en: { "half.translated": "Half" }, ru: {} },
    })
    expect(report.missing).toEqual([{ key: "half.translated", file: "component.tsx", line: 1, absentIn: ["ru"] }])
  })

  test("reports a data-field key, not just a direct t() call", () => {
    const report = checkCoverage({
      files: [{ file: "tool.ts", text: `ask({ questionKey: "tool.question" })` }],
      catalogs: base,
    })
    expect(report.missing.map((entry) => entry.key)).toEqual(["tool.question"])
  })

  test("accepts single-quoted and template-literal keys and reports the right line", () => {
    const report = checkCoverage({
      files: [
        {
          file: "component.tsx",
          text: ['t("known.key")', "// second line", "const x = t('single.missing')", "const y = t(`template.missing`)"].join(
            "\n",
          ),
        },
      ],
      catalogs: base,
    })
    expect(report.missing).toEqual([
      { key: "single.missing", file: "component.tsx", line: 3, absentIn: ["en", "ru"] },
      { key: "template.missing", file: "component.tsx", line: 4, absentIn: ["en", "ru"] },
    ])
  })

  test("a plain string literal is not a key request", () => {
    const report = checkCoverage({
      files: [{ file: "component.tsx", text: `const message = "something.explained.in.words"` }],
      catalogs: base,
    })
    expect(report.missing).toEqual([])
  })

  test("reports a catalog key no source references as an orphan", () => {
    const report = checkCoverage({ files: [{ file: "component.tsx", text: `t("known.key")` }], catalogs: base })
    expect(report.referenced).toBe(1)
    expect(report.orphans).toEqual([])

    const unused = checkCoverage({
      files: [{ file: "component.tsx", text: `t("known.key")` }],
      catalogs: { en: { ...base.en, "dead.key": "Dead" }, ru: { ...base.ru, "dead.key": "Мёртвый" } },
    })
    expect(unused.orphans).toEqual(["dead.key"])
  })

  test("a literal in data (not a t() call) still marks a key as used", () => {
    const report = checkCoverage({
      files: [{ file: "log.ts", text: `return { key: "known.key", params: {} }` }],
      catalogs: base,
    })
    expect(report.orphans).toEqual([])
  })

  test("keys built from a dynamic family are neither missing nor orphans", () => {
    const files: SourceFile[] = [{ file: "settings.ts", text: "const field = { labelKey: `permission.${action}` }" }]
    const report = checkCoverage({
      files,
      catalogs: { en: { "permission.bash": "Bash" }, ru: { "permission.bash": "Bash" } },
    })
    expect(report.missing).toEqual([])
    expect(report.orphans).toEqual([])
    expect([...collectReferences(files).families]).toEqual(["permission."])
  })

  test("reports a key that exists in one locale but not the other even with no source", () => {
    const report = checkCoverage({
      files: [],
      catalogs: { en: { "only.english": "Only" }, ru: {} },
    })
    expect(report.inconsistent).toEqual([{ key: "only.english", absentIn: ["ru"] }])
    expect(report.orphans).toEqual(["only.english"])
  })
})

/**
 * Command labels are registered as data (`title:` in a `useBindings` block) and
 * translated by phrase at render time. A title that is not in `phrases` stays
 * English in the Russian UI — the palette was a mix of both languages for
 * exactly this reason. Restricting the scan to files that register bindings
 * keeps schema descriptions and server text out of the check.
 */
describe("command palette phrase coverage", () => {
  test("every English command title has a Russian phrase", async () => {
    const missing: string[] = []
    for (const file of await sources()) {
      if (!file.text.includes("useBindings(")) continue
      file.text.split("\n").forEach((line, index) => {
        if (!/\btitle:/.test(line)) return
        for (const match of line.matchAll(/"([^"]{2,90})"/g)) {
          const value = match[1]!
          if (/[\u0400-\u04FF]/.test(value)) return // already Russian
          if (value.includes("${")) return // interpolation, not a label
          if (/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/.test(value)) return // i18n key
          if (/^[a-z0-9_]+$/.test(value)) return // identifier-like hint slug
          if (value in phrases) return
          missing.push(`${file.file}:${index + 1}: ${value}`)
        }
      })
    }
    expect(missing).toEqual([])
  })
})
