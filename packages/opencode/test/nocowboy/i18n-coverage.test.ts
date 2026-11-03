import { describe, expect, test } from "bun:test"
import { readFile } from "fs/promises"
import path from "path"
import { I18n } from "@tui/context/i18n-catalog"

/**
 * Missing-key detection.
 *
 * The catalog is typed as `Record<Key, string>`, so a missing entry fails the
 * typecheck. This test covers the other half: a `t("key")` call added to a
 * component with a key that was never added to the catalog. That is the
 * realistic regression — the UI silently renders the key itself.
 */
const ROOTS = [
  path.join(import.meta.dir, "../../src/cli/cmd/tui"),
  path.join(import.meta.dir, "../../src/nocowboy/cli/cmd/tui"),
  path.join(import.meta.dir, "../../src/nocowboy/components"),
]

async function sourceFiles(): Promise<string[]> {
  const files: string[] = []
  for (const root of ROOTS) {
    const glob = new Bun.Glob("**/*.{ts,tsx}")
    for await (const file of glob.scan({ cwd: root, absolute: true })) files.push(file)
  }
  return files
}

describe("i18n catalog coverage", () => {
  test("every literal t() key exists in both dictionaries", async () => {
    const ru = I18n.getStrings("ru") as Record<string, string>
    const en = I18n.getStrings("en") as Record<string, string>
    const missing: string[] = []
    for (const file of await sourceFiles()) {
      const source = await readFile(file, "utf-8")
      for (const match of source.matchAll(/\bt\("([a-zA-Z0-9_.]+)"/g)) {
        const key = match[1]!
        if (!(key in en) || !(key in ru)) missing.push(`${path.relative(process.cwd(), file)}: ${key}`)
      }
    }
    expect(missing).toEqual([])
  })

  test("every catalog key is translated in both languages", () => {
    const ru = I18n.getStrings("ru") as Record<string, string>
    const en = I18n.getStrings("en") as Record<string, string>
    const keys = Object.keys(en)
    expect(keys.length).toBeGreaterThan(200)
    for (const key of keys) {
      expect(typeof ru[key]).toBe("string")
      expect(ru[key]!.length).toBeGreaterThan(0)
      expect(en[key]!.length).toBeGreaterThan(0)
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
