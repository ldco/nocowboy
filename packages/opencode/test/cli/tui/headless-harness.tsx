/** @jsxImportSource @opentui/solid */
/**
 * Headless mount harness for the TUI render tests.
 *
 * It goes through the same `mountTui` seam as production: the application tree,
 * providers and keymap are built by `TuiProviders`, and the only difference is
 * the injected renderer factory, which returns an in-memory renderer from
 * `@opentui/core/testing` instead of a real terminal renderer.
 */
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { JSX } from "solid-js"
import { mountTui, type TuiApp, type TuiInput } from "@/nocowboy/cli/cmd/tui/app"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createFetch, eventSource, json } from "../cmd/tui/sync-fixture"

export type HeadlessHarness = {
  app: TuiApp
  renderer: TestRendererSetup
}

export type HeadlessOptions = {
  width?: number
  height?: number
  input?: Partial<TuiInput>
}

export const harnessSession = {
  id: "ses_harness",
  title: "Harness session",
  time: { created: 1, updated: 2 },
  version: "1",
}

/**
 * The fake server covers exactly the endpoints SyncProvider bootstraps from.
 * Anything else fails loudly instead of being silently skipped.
 */
export function harnessFetch() {
  return createFetch((url) => {
    // The roadmap tab's audit control posts a command. Answer it so tests can
    // follow the mouse path without a real server.
    if (url.pathname.startsWith("/session/") && url.pathname.endsWith("/command")) {
      return json({ info: {}, parts: [] })
    }
    switch (url.pathname) {
      case "/session":
        return json([harnessSession])
      case "/experimental/session":
        return json([{ ...harnessSession, id: "ses_older", title: "Earlier session" }])
      case "/command":
        return json([
          {
            name: "review",
            description: "Review the current diff",
            source: "command",
            template: "Review the changes and report problems.",
            hints: [],
          },
        ])
      case "/config/warnings":
        return json([])
      case "/vcs/status":
        return json([])
      default:
        return undefined
    }
  })
}

/**
 * `root` replaces the app tree for component-level tests. Omit it to mount the
 * REAL application shell (home screen, TopBar/BottomBar, shell sidebar) — the
 * only honest way to assert that a layout holds on the first screen too.
 */
export async function mountHeadless(root?: () => JSX.Element, options: HeadlessOptions = {}): Promise<HeadlessHarness> {
  const width = options.width ?? 120
  const height = options.height ?? 40
  const calls = harnessFetch()

  let renderer!: TestRendererSetup
  const app = await mountTui(
    {
      url: "http://harness",
      directory: "/tmp/harness",
      args: {},
      // Pin the tier: assertions in these tests name BMP glyphs and ASCII
      // spinner frames, so they must not inherit the terminal-detected default.
      config: createTuiResolvedConfig({ icons: "unicode" }),
      fetch: calls.fetch,
      events: eventSource(),
      ...options.input,
    },
    {
      mode: "dark",
      root,
      createRenderer: async (config) => {
        renderer = await createTestRenderer({ ...config, width, height })
        return renderer.renderer
      },
    },
  )

  return { app, renderer }
}

/**
 * Render until the frame contains `needle`. Provider readiness (KV, theme,
 * sync) is asynchronous, so the first paint is empty; polling the actual frame
 * keeps the assertion content-based instead of timer-based.
 */
export async function waitForText(
  setup: TestRendererSetup,
  needle: string,
  timeoutMs = 5000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await setup.renderOnce()
    last = setup.captureCharFrame()
    if (last.includes(needle)) return last
    await Bun.sleep(10)
  }
  throw new Error(`timed out waiting for "${needle}" after ${timeoutMs}ms; last frame:\n${last}`)
}

/**
 * Real cell column of a glyph, derived from rendered span widths.
 *
 * `captureCharFrame` is a character string: a wide glyph (East-Asian-ambiguous
 * icons such as `ℹ`) occupies two cells on screen but one character in the
 * string, so string indices drift from columns and mouse clicks miss. Summing
 * span widths gives the column the renderer actually hit-tests.
 */
export function locateGlyph(harness: HeadlessHarness, glyph: string): { x: number; y: number } {
  const frame = harness.renderer.captureSpans()
  for (let y = 0; y < frame.lines.length; y++) {
    let x = 0
    for (const span of frame.lines[y]!.spans) {
      const index = span.text.indexOf(glyph)
      if (index >= 0) return { x: x + index, y }
      x += span.width
    }
  }
  throw new Error(`glyph "${glyph}" not found in frame:\n${harness.renderer.captureCharFrame()}`)
}
