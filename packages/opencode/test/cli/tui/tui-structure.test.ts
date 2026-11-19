// TUI source-structure tests: files, imports and labels, without a pty. The
// runtime checks live in `tui-pty.test.ts` so a leaking harness cannot hang this.
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { resolve } from "node:path"

// Resolve the project root by walking up from this test file until we find package.json
function findProjectRoot(startDir: string): string {
  let dir = startDir
  while (dir !== "/") {
    if (existsSync(resolve(dir, "package.json"))) return dir
    dir = resolve(dir, "..")
  }
  throw new Error("Cannot find project root")
}
const PROJECT_ROOT = findProjectRoot(import.meta.dirname)
const PLATFORM_ROOT = resolve(PROJECT_ROOT, "src/cli/cmd/tui")
const FEATURE_ROOT = resolve(PROJECT_ROOT, "src/nocowboy/cli/cmd/tui")
const SRC_ROOT = resolve(PROJECT_ROOT, "src")
// Files are addressed by TUI-relative path and resolved against the layer that owns them.
const tui = (rel: string) => {
  const feature = resolve(FEATURE_ROOT, rel)
  return existsSync(feature) ? feature : resolve(PLATFORM_ROOT, rel)
}

const readFile = (p: string) => Bun.file(p).text()

test("B1. Theme nocowboy.json has correct colors (yellow warning, not 'darkOrange')", async () => {
  const t = JSON.parse(await readFile(tui("context/theme/nocowboy.json")))
  expect(t.defs.darkYellow).toBe("#ffff00")
  expect(t.defs.darkOrange).toBeUndefined()
  expect(t.theme.warning).toEqual({ dark: "darkYellow", light: "lightYellow" })
})

test("B2. Sidebar context plugin has Balance display + fetchBalance", async () => {
  const f = await readFile(tui("feature-plugins/sidebar/context.tsx"))
  expect(f).toContain("Balance")
  expect(f).toContain("fetchBalance")
})

test("B3. LSP sidebar plugin exists and shows status", async () => {
  const f = await readFile(tui("feature-plugins/sidebar/lsp.tsx"))
  expect(f).toContain("LSP")
  expect(f).toContain("disabled")
})

test("B4. Settings tab renders the config editor and handles Escape", async () => {
  const f = await readFile(tui("routes/session/sidebar.tsx"))
  expect(f).toContain("useKeyboard")
  expect(f).toContain("settingsSections")
  expect(f).toContain("LanguageRow")
})

test("B5. Model dialog has cost label function", async () => {
  const f = await readFile(tui("component/dialog-model.tsx"))
  expect(f).toContain("costLabel")
  expect(f).toContain("/M")
})

test("B6. Theme mappings use semantic names (warning, error, success)", async () => {
  const t = JSON.parse(await readFile(tui("context/theme/nocowboy.json")))
  expect(t.theme.warning).toBeDefined()
  expect(t.theme.error).toBeDefined()
  expect(t.theme.success).toBeDefined()
  expect(t.theme.primary).toBeDefined()
  expect(t.theme.accent).toBeDefined()
})

test("B7. LSP sidebar plugin exposes a click target", async () => {
  // FoldSection owns the click target; the section stays interactive and labelled.
  const f = await readFile(tui("feature-plugins/sidebar/lsp.tsx"))
  expect(f).toContain("FoldSection")
  expect(f).toContain('t("sidebar.lsp")')
})

test("B8. Sidebar indexing info tab has NO clickable elements (info only)", async () => {
  const f = await readFile(resolve(SRC_ROOT, "nocowboy/plugins/sidebar-indexing.tsx"))
  expect(f).not.toContain("onMouseUp={() => refresh()}")
  expect(f).not.toContain("onMouseDown")
  expect(f).not.toContain("click to retry")
})

test("B9. LSP and Indexing render as sidebar plugins, sidebar keeps keyboard nav", async () => {
  const lsp = await readFile(tui("feature-plugins/sidebar/lsp.tsx"))
  expect(lsp).toContain("FoldSection")
  expect(lsp).toContain("sidebar_content")

  const indexing = await readFile(resolve(SRC_ROOT, "nocowboy/plugins/sidebar-indexing.tsx"))
  expect(indexing).toContain("sidebar_content")
  expect(indexing).toContain("Code Indexing")

  const sidebar = await readFile(tui("routes/session/sidebar.tsx"))
  expect(sidebar).toContain("useKeyboard")
  expect(sidebar).toContain("useBindings")
})

test("B10. Theme warning color stays yellow #ffff00, not changed to brand", async () => {
  const t = JSON.parse(await readFile(tui("context/theme/nocowboy.json")))
  expect(t.defs.darkYellow).toBe("#ffff00")
  expect(t.theme.primary).toBeDefined()
  expect(t.theme.primary.dark).toBe("darkPrimary")
})

test("B11. Config file exists at PROJECT_ROOT/nocowboy.jsonc", async () => {
  expect(existsSync(resolve(PROJECT_ROOT, "nocowboy.jsonc"))).toBe(true)
  const text = await readFile(resolve(PROJECT_ROOT, "nocowboy.jsonc"))
  expect(text).toContain("lsp")
})

test("B12. The app tree wraps the UI in the i18n provider", async () => {
  const app = await readFile(tui("app.tsx"))
  // The bridge sits inside SyncProvider (it reads the synced language).
  const syncAt = app.indexOf("<SyncProvider>")
  const i18nAt = app.indexOf("<NoCowboyI18n>")
  const closeAt = app.indexOf("</NoCowboyI18n>")
  expect(syncAt).toBeGreaterThan(-1)
  expect(i18nAt).toBeGreaterThan(syncAt)
  expect(closeAt).toBeGreaterThan(i18nAt)
  const bridge = await readFile(resolve(SRC_ROOT, "nocowboy/cli/cmd/tui/context/i18n-bridge.tsx"))
  expect(bridge).toContain("I18nProvider")
  expect(bridge).toContain("sync.data.config")
})

test("B13. The sidebar and session list read their labels from the dictionary", async () => {
  const sidebar = await readFile(tui("routes/session/sidebar.tsx"))
  expect(sidebar).toContain("useI18n")
  expect(sidebar).toContain('labelKey: "settings.title"')
  // Icons are translated through the hint line: the key lives in data.
  expect(sidebar).toContain("t(tip().labelKey)")
  const sessionList = await readFile(tui("component/dialog-session-list.tsx"))
  expect(sessionList).toContain("useI18n")
  expect(sessionList).toContain('t("sessions.')
})

test("B14. The prompt registers the attach and paste commands used by the buttons", async () => {
  // Split across modules: a command that moves still has to be registered.
  const dir = resolve(SRC_ROOT, "nocowboy/cli/cmd/tui/component/prompt")
  const files = (await readdir(dir)).filter((name) => /\.[jt]sx?$/.test(name))
  expect(files.length).toBeGreaterThan(10)
  const prompt = (await Promise.all(files.map((name) => readFile(resolve(dir, name))))).join("\n")
  expect(prompt).toContain('name: "prompt.attach"')
  expect(prompt).toContain('name: "prompt.paste"')
  for (const name of ["attach", "paste"]) {
    const button = await readFile(resolve(SRC_ROOT, `nocowboy/components/${name}-button.tsx`))
    expect(button).toContain(`dispatchCommand("prompt.${name}")`)
  }
})

test("B16. No dialog title or placeholder is a hardcoded English literal", async () => {
  // A `title="Something"` literal would silently stay English in both locales.
  const offenders: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = resolve(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (!entry.name.endsWith(".tsx")) continue
      const text = await readFile(full)
      for (const match of text.matchAll(/(title|placeholder)="[A-Z][^"]*"/g)) {
        offenders.push(`${full.slice(SRC_ROOT.length + 1)}: ${match[0]}`)
      }
    }
  }
  await walk(PLATFORM_ROOT)
  await walk(FEATURE_ROOT)
  expect(offenders).toEqual([])
})

test("B15. The sidebar mounts the language switcher and keeps no debug logging", async () => {
  const sidebar = await readFile(tui("routes/session/sidebar.tsx"))
  expect(sidebar).toContain("<LanguageRow />")
  // A previous session left console.log + appendFileSync("/tmp/nocowboy-sidebar.log")
  // in this module; it must not come back.
  expect(sidebar).not.toContain("appendFileSync")
  expect(sidebar).not.toContain("/tmp/nocowboy-sidebar.log")
  expect(sidebar).not.toMatch(/console\.log\(/)

  const row = await readFile(resolve(SRC_ROOT, "nocowboy/cli/cmd/tui/component/language-row.tsx"))
  expect(row).toContain('t("settings.language")')
  expect(row).toContain("sdk.client.config")
  expect(row).toContain(".update(")
  expect(row).toContain("lang")
})

test("B17. The task list moved from the Info tab into the Roadmap tab", async () => {
  // It used to share the Info tab with ~10 plugins; the Roadmap tab owns it now.
  const todo = await readFile(tui("feature-plugins/sidebar/todo.tsx"))
  expect(todo).toContain("sidebar_roadmap_tasks")
  expect(todo).not.toContain("sidebar_content")

  const sidebar = await readFile(tui("routes/session/sidebar.tsx"))
  // The icon must not be muted while the session still has tasks.
  expect(sidebar).toContain('name="sidebar_roadmap_tasks"')
  expect(sidebar).toContain("sync.data.todo[props.sessionID]")
})
