/**
 * Comprehensive TUI test suite — covers all aspects of the TUI.
 *
 * Part A: Runtime tests (spawn TUI, check output)
 * Part B: Source code structure tests (verify files, imports, functions exist)
 */
import { beforeAll, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { captureTui, plain, type PtyRender } from "./pty-harness"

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
// The TUI is split into a shared platform and a NoCowboy feature layer. Tests
// address files by their TUI-relative path and resolve against whichever root
// owns them.
const tui = (rel: string) => {
  const feature = resolve(FEATURE_ROOT, rel)
  return existsSync(feature) ? feature : resolve(PLATFORM_ROOT, rel)
}

// ============================================================
// PART A — Runtime tests (real TUI process on a node-pty terminal)
// ============================================================

let render: PtyRender | undefined
let output = ""
let frame = ""

beforeAll(async () => {
  render = await captureTui({
    cwd: PROJECT_ROOT,
    command: "bun",
    args: ["run", "--conditions=browser", resolve(PROJECT_ROOT, "src/index.ts")],
    ready: (text) => text.includes("NoCowboy") && text.length > 5_000,
  })
  output = render.output
  frame = plain(output)
}, 45_000)

test("A1. TUI starts on a pty and renders a full frame", () => {
  expect(output).toContain("\x1b[?1049h") // entered the alternate screen
  expect(output.length).toBeGreaterThan(5_000)
  expect(frame.length).toBeGreaterThan(200)
  expect(output).toMatch(/\x1b\[38;2;\d+;\d+;\d+m/)
})

test("A2. No fatal errors on startup", () => {
  const fatal = [
    "TuiConfig context must be used",
    "Keymap not found",
    "require is not defined",
    "appears to be invalid",
    "may have expired",
    "invalid API key",
    "Declaration or statement expected",
  ]
  for (const p of fatal) expect(output).not.toMatch(new RegExp(p, "i"))
})

test("A3. Brand orange #ff6800 present in rendered output", () => {
  expect(output).toMatch(/\x1b\[38;2;255;104;0m/)
})

test("A4. No debug console.error left in startup output", () => {
  expect(output).not.toContain("LSP toggle")
  expect(output).not.toContain("toggleLsp called")
})

// ============================================================
// PART B — Source code structure tests (compile-time verification)
// ============================================================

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
  // LSP status moved out of the settings editor into its own feature plugin.
  const f = await readFile(tui("feature-plugins/sidebar/lsp.tsx"))
  // The click target lives in the shared SectionHeader now; the section still
  // has to be interactive and labelled.
  expect(f).toContain("SectionHeader")
  expect(f).toContain("onToggle")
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
  expect(lsp).toContain("SectionHeader")
  expect(lsp).toContain("onToggle")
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
  // The bridge must sit inside SyncProvider (it reads the synced language) and
  // wrap the rest of the tree.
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
  // Tab labels keep the key in data and translate at render, so a language
  // switch re-renders them instead of freezing the label at mount time.
  expect(sidebar).toContain('labelKey: "settings.title"')
  // Icons are translated through the hint line, so the key still lives in data.
  expect(sidebar).toContain("t(tip().labelKey)")
  const sessionList = await readFile(tui("component/dialog-session-list.tsx"))
  expect(sessionList).toContain("useI18n")
  expect(sessionList).toContain('t("sessions.')
})

test("B14. The prompt registers the attach and paste commands used by the buttons", async () => {
  const prompt = await readFile(tui("component/prompt/index.tsx"))
  expect(prompt).toContain('name: "prompt.attach"')
  expect(prompt).toContain('name: "prompt.paste"')
  const attach = await readFile(resolve(SRC_ROOT, "nocowboy/components/attach-button.tsx"))
  expect(attach).toContain('dispatchCommand("prompt.attach")')
  const paste = await readFile(resolve(SRC_ROOT, "nocowboy/components/paste-button.tsx"))
  expect(paste).toContain('dispatchCommand("prompt.paste")')
})

test("B16. No dialog title or placeholder is a hardcoded English literal", async () => {
  // Localization is only real if new dialogs keep using the dictionary: a
  // `title="Something"` literal would silently stay English in both languages.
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
