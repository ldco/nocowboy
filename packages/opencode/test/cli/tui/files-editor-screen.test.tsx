/** @jsxImportSource @opentui/solid */
/**
 * Files → Editor workflow.
 *
 * Clicking a file must open the Editor screen, never the Chat tab: the
 * conversation keeps its content while the user inspects code. The file state
 * also survives leaving and re-entering the Editor tab.
 */
import { afterEach, expect, test } from "bun:test"
import { Show } from "solid-js"
import { ScreenProvider, useScreen, BottomBar } from "@/nocowboy/components/nocowboy-bars"
import { WorkbenchProvider } from "@/nocowboy/components/workbench"
import { FilesScreen } from "@/nocowboy/components/files-screen"
import { EditorScreen } from "@/nocowboy/components/editor-screen"
import { json } from "../cmd/tui/sync-fixture"
import { harnessFetch, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 80
const HEIGHT = 24

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

function WorkbenchHarness() {
  const screen = useScreen()
  return (
    <box flexDirection="column" width={WIDTH} height={HEIGHT}>
      <Show when={screen.screen() === "chat"}>
        <text>CHAT HISTORY</text>
      </Show>
      <Show when={screen.screen() === "files"}>
        <FilesScreen />
      </Show>
      <Show when={screen.screen() === "edit"}>
        <EditorScreen />
      </Show>
      <BottomBar />
    </box>
  )
}

type Override = (
  url: URL,
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
) => Response | undefined | Promise<Response | undefined>

type WriteBody = { path: string; content: string }

function methodOf(
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
): string {
  if (init?.method) return init.method.toUpperCase()
  return input instanceof Request ? input.method.toUpperCase() : "GET"
}

async function bodyOf(
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
): Promise<WriteBody | undefined> {
  const raw =
    init?.body !== undefined && init?.body !== null
      ? String(init.body)
      : input instanceof Request
        ? await input.clone().text()
        : ""
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as WriteBody
  } catch {
    return undefined
  }
}

async function mountWorkbench(content = "line one\nline two\nline three", override?: Override) {
  const base = harnessFetch()
  const fetch = (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const custom = await override?.(url, input, init)
    if (custom) return custom
    if (url.pathname === "/vcs/status") {
      return json([
        { file: "src/app.ts", additions: 2, deletions: 1, status: "modified", code: " M" },
      ])
    }
    if (url.pathname === "/file") {
      return json([{ name: "src", path: "src", absolute: "/tmp/harness/src", type: "directory", ignored: false }])
    }
    if (url.pathname === "/file/content") {
      return json({ type: "text", content })
    }
    return base.fetch(input, init)
  }) as typeof globalThis.fetch

  const harness = await mountHeadless(
    () => (
      <ScreenProvider>
        <WorkbenchProvider>
          <WorkbenchHarness />
        </WorkbenchProvider>
      </ScreenProvider>
    ),
    { width: WIDTH, height: HEIGHT, input: { fetch } },
  )
  current = harness
  await openFiles(harness)
  return harness
}

async function openFiles(harness: HeadlessHarness) {
  const frame = await waitForText(harness.renderer, "Files")
  const tab = locate(frame, "Files")
  await harness.renderer.mockMouse.click(tab.x, tab.y)
  await waitForText(harness.renderer, "Changed files")
}

test("clicking a file opens the Editor tab instead of the Chat tab", async () => {
  const harness = await mountWorkbench()

  const files = await waitForText(harness.renderer, "src/app.ts")
  expect(files).toContain("Changed files · 1")

  const file = locate(files, "src/app.ts")
  await harness.renderer.mockMouse.click(file.x, file.y)

  // The Editor renders the file with line numbers; the Chat tab was never used.
  const editor = await waitForText(harness.renderer, "line one")
  expect(editor).toContain("1  line one")
  expect(editor).toContain("3  line three")
  expect(editor).not.toContain("CHAT HISTORY")
})

test("the Chat tab keeps its state while a file is open and the Editor keeps the file", async () => {
  const harness = await mountWorkbench()

  const files = await waitForText(harness.renderer, "src/app.ts")
  const file = locate(files, "src/app.ts")
  await harness.renderer.mockMouse.click(file.x, file.y)
  await waitForText(harness.renderer, "line one")

  // Chat is one click away and untouched.
  let frame = harness.renderer.captureCharFrame()
  const chatTab = locate(frame, "Chat")
  await harness.renderer.mockMouse.click(chatTab.x, chatTab.y)
  frame = await waitForText(harness.renderer, "CHAT HISTORY")

  // Back to the Editor: the same file is still loaded.
  const editorTab = locate(frame, "Edit")
  await harness.renderer.mockMouse.click(editorTab.x, editorTab.y)
  frame = await waitForText(harness.renderer, "line one")
  expect(frame).toContain("1  line one")

  // And the chat history is still intact after another round trip.
  const back = locate(frame, "Chat")
  await harness.renderer.mockMouse.click(back.x, back.y)
  expect(await waitForText(harness.renderer, "CHAT HISTORY")).toContain("CHAT HISTORY")
})

test("the Editor restores its scroll position after a Chat round trip", async () => {
  const content = Array.from({ length: 80 }, (_, index) => `row ${index + 1}`).join("\n")
  const harness = await mountWorkbench(content)

  const files = await waitForText(harness.renderer, "src/app.ts")
  const file = locate(files, "src/app.ts")
  await harness.renderer.mockMouse.click(file.x, file.y)
  const editor = await waitForText(harness.renderer, "row 1")
  const inside = locate(editor, "row 1")

  for (let index = 0; index < 80; index++) {
    await harness.renderer.mockMouse.scroll(inside.x, inside.y, "down")
  }
  await waitForText(harness.renderer, "row 80")

  // Chat and back: the editor must return to the same offset, not to line 1.
  let frame = harness.renderer.captureCharFrame()
  const chatTab = locate(frame, "Chat")
  await harness.renderer.mockMouse.click(chatTab.x, chatTab.y)
  frame = await waitForText(harness.renderer, "CHAT HISTORY")
  const editorTab = locate(frame, "Edit")
  await harness.renderer.mockMouse.click(editorTab.x, editorTab.y)
  frame = await waitForText(harness.renderer, "row 80")
  expect(frame).not.toContain("row 1")
})

test("the Editor explains an unreadable file", async () => {
  const base = harnessFetch()
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0]) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === "/vcs/status") {
      return json([{ file: "gone.ts", additions: 1, deletions: 0, status: "deleted", code: " D" }])
    }
    if (url.pathname === "/file") return json([])
    if (url.pathname === "/file/content") {
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 })
    }
    return base.fetch(input)
  }) as typeof globalThis.fetch

  const harness = await mountHeadless(
    () => (
      <ScreenProvider>
        <WorkbenchProvider>
          <WorkbenchHarness />
        </WorkbenchProvider>
      </ScreenProvider>
    ),
    { width: WIDTH, height: HEIGHT, input: { fetch } },
  )
  current = harness
  await openFiles(harness)

  const files = await waitForText(harness.renderer, "gone.ts")
  const row = locate(files, "gone.ts")
  await harness.renderer.mockMouse.click(row.x, row.y)
  const editor = await waitForText(harness.renderer, "File not found")
  expect(editor).toContain("gone.ts")
})

test("a changed row opens the diff mode and renders the added line", async () => {
  const patch = ["@@ -1,2 +1,3 @@", " line one", " line two", "+line added"].join("\n")
  const harness = await mountWorkbench("line one\nline two", (url) => {
    if (url.pathname === "/file/content") {
      return json({ type: "text", content: "line one\nline two", diff: patch })
    }
  })

  const files = await waitForText(harness.renderer, "src/app.ts")
  const row = locate(files, "src/app.ts")
  await harness.renderer.mockMouse.click(row.x, row.y)

  const editor = await waitForText(harness.renderer, "line added")
  expect(editor).toContain("[Diff]")
})

test("[Edit] shows the textarea and [Save] posts the edited text", async () => {
  const writes: WriteBody[] = []
  const harness = await mountWorkbench(undefined, async (url, input, init) => {
    if (url.pathname === "/file/content" && methodOf(input, init) === "POST") {
      const body = await bodyOf(input, init)
      if (body) writes.push(body)
      return json({ ok: true })
    }
  })

  const files = await waitForText(harness.renderer, "src/app.ts")
  const row = locate(files, "src/app.ts")
  await harness.renderer.mockMouse.click(row.x, row.y)
  const view = await waitForText(harness.renderer, "line one")

  const edit = locate(view, "[Edit]")
  await harness.renderer.mockMouse.click(edit.x, edit.y)
  await waitForText(harness.renderer, "[Save]")

  // The textarea is focused on mount; one keystroke makes it dirty.
  await harness.renderer.mockInput.typeText("X")
  const dirty = await waitForText(harness.renderer, "unsaved")
  expect(dirty).toContain("[Save]")

  const save = locate(dirty, "[Save]")
  await harness.renderer.mockMouse.click(save.x, save.y)

  const deadline = Date.now() + 3000
  while (writes.length === 0 && Date.now() < deadline) {
    await harness.renderer.renderOnce()
    await Bun.sleep(10)
  }
  expect(writes).toHaveLength(1)
  expect(writes[0]!.path).toBe("src/app.ts")
  expect(writes[0]!.content).toContain("X")
  expect(writes[0]!.content).toContain("line one")
})
