/** @jsxImportSource @opentui/solid */
/**
 * A roadmap row opens its ticket in the Editor screen, not a modal.
 *
 * The file is read through the fake server (which serves the real temp file),
 * so the test covers the full click → resolve → read → render path. A missing
 * ticket offers the create action, which writes the canonical
 * `docs/features/<id>.md`.
 */
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Show } from "solid-js"
import { ScreenProvider, useScreen } from "@/nocowboy/components/nocowboy-bars"
import { WorkbenchProvider } from "@/nocowboy/components/workbench"
import { RoadmapChecklistView } from "@/nocowboy/plugins/sidebar-roadmap"
import { EditorScreen } from "@/nocowboy/components/editor-screen"
import { json } from "../cmd/tui/sync-fixture"
import { harnessFetch, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 100
const HEIGHT = 40
// A private project directory: the shared sync-fixture directory is reused by
// other TUI suites, and parallel docs/roadmap.json writes would cross-contaminate.
const ROOT = mkdtempSync(path.join(os.tmpdir(), "nocowboy-ticket-editor-"))
const ROADMAP = path.join(ROOT, "docs", "roadmap.json")

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
  rmSync(ROOT, { recursive: true, force: true })
})

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

function writeRoadmap(features: unknown[]) {
  mkdirSync(path.dirname(ROADMAP), { recursive: true })
  writeFileSync(ROADMAP, JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }) + "\n")
}

function writeTicket(relative: string, content: string) {
  const file = path.join(ROOT, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function Harness() {
  const screen = useScreen()
  return (
    <box flexDirection="column" width={WIDTH} height={HEIGHT}>
      <Show when={screen.screen() === "chat"}>
        <text>CHAT HISTORY</text>
        <RoadmapChecklistView session_id="ses_harness" />
      </Show>
      <Show when={screen.screen() === "edit"}>
        <EditorScreen />
      </Show>
    </box>
  )
}

/** The fake server serves files from the temp project, so create is observable. */
async function mountTicketEditor(width = WIDTH, height = HEIGHT) {
  const base = harnessFetch()
  const fetch = (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    // The project must be the private directory, not the shared fixture path.
    if (url.pathname === "/path") {
      return json({ home: "", state: "", config: "", worktree: ROOT, directory: ROOT })
    }
    if (url.pathname === "/file/content") {
      const file = path.join(ROOT, url.searchParams.get("path") ?? "")
      try {
        return json({ type: "text", content: readFileSync(file, "utf8") })
      } catch {
        // A missing file is empty text, exactly like the real endpoint.
        return json({ type: "text", content: "" })
      }
    }
    return base.fetch(input, init)
  }) as typeof globalThis.fetch

  const harness = await mountHeadless(
    () => (
      <ScreenProvider>
        <WorkbenchProvider>
          <Harness />
        </WorkbenchProvider>
      </ScreenProvider>
    ),
    { width, height, input: { fetch } },
  )
  current = harness
  return harness
}

test("clicking a roadmap row shows the full ticket in the Editor", async () => {
  writeRoadmap([{ id: "r-ticket", title: "Ticket one", status: "planned" }])
  writeTicket("docs/features/r-ticket.md", "# Ticket one\n\nFull body line\n")

  const harness = await mountTicketEditor()
  const list = await waitForText(harness.renderer, "Ticket one")
  const row = locate(list, "Ticket one")
  await harness.renderer.mockMouse.click(row.x, row.y)

  const editor = await waitForText(harness.renderer, "Full body line")
  // Markdown is rendered, not dumped with its heading marker.
  expect(editor).toContain("Ticket one")
  expect(editor).not.toContain("# Ticket one")
  // The origin bar carries the roadmap metadata.
  expect(editor).toContain("Status:")
  expect(editor).toContain("Agent:")
  expect(editor).toContain("Created:")
  expect(editor).toContain("Changed:")
  expect(editor).not.toContain("CHAT HISTORY")
})

test("a markdown ticket still renders in a narrow 80x24 terminal", async () => {
  writeRoadmap([{ id: "r-narrow", title: "Narrow ticket", status: "planned" }])
  writeTicket("docs/features/r-narrow.md", "# Narrow ticket\n\nA body that must wrap instead of disappearing.\n")

  const harness = await mountTicketEditor(80, 24)
  const list = await waitForText(harness.renderer, "Narrow ticket")
  const row = locate(list, "Narrow ticket")
  await harness.renderer.mockMouse.click(row.x, row.y)

  const editor = await waitForText(harness.renderer, "A body that must wrap")
  expect(editor).toContain("Narrow ticket")
  expect(editor).toContain("Status:")
})

test("a missing ticket offers create and writes docs/features/<id>.md", async () => {
  writeRoadmap([{ id: "r-new", title: "New ticket", status: "planned" }])

  const harness = await mountTicketEditor()
  const list = await waitForText(harness.renderer, "New ticket")
  const row = locate(list, "New ticket")
  await harness.renderer.mockMouse.click(row.x, row.y)

  const missing = await waitForText(harness.renderer, "Ticket file not found")
  expect(missing).toContain("[Create file]")
  const button = locate(missing, "[Create file]")
  await harness.renderer.mockMouse.click(button.x + 1, button.y)

  // The create action writes the canonical file, then the body appears.
  await waitForText(harness.renderer, "New ticket")
  const created = path.join(ROOT, "docs", "features", "r-new.md")
  const text = readFileSync(created, "utf8")
  expect(text).toContain("# New ticket")
  expect(text).toContain("ID: `r-new`")
})

test("an empty ticket switches to the textarea instead of staying blank", async () => {
  writeRoadmap([{ id: "r-empty", title: "Empty ticket", status: "planned" }])
  writeTicket("docs/features/r-empty.md", "   \n")

  const harness = await mountTicketEditor()
  const list = await waitForText(harness.renderer, "Empty ticket")
  const row = locate(list, "Empty ticket")
  await harness.renderer.mockMouse.click(row.x, row.y)

  const blank = await waitForText(harness.renderer, "Ticket is empty")
  const edit = locate(blank, "[Edit]")
  await harness.renderer.mockMouse.click(edit.x, edit.y)

  await waitForText(harness.renderer, "[Save]")
  await harness.renderer.mockInput.typeText("X")
  const typed = await waitForText(harness.renderer, "unsaved")
  expect(typed).toContain("X")
})

test("[← Chat] returns to the untouched chat", async () => {
  writeRoadmap([{ id: "r-back", title: "Back ticket", status: "planned" }])
  writeTicket("docs/features/r-back.md", "# Back ticket\n\nBody\n")

  const harness = await mountTicketEditor()
  const list = await waitForText(harness.renderer, "Back ticket")
  const row = locate(list, "Back ticket")
  await harness.renderer.mockMouse.click(row.x, row.y)
  const editor = await waitForText(harness.renderer, "Body")

  const back = locate(editor, "Chat")
  await harness.renderer.mockMouse.click(back.x, back.y)
  const chat = await waitForText(harness.renderer, "CHAT HISTORY")
  expect(chat).toContain("Back ticket")
})
