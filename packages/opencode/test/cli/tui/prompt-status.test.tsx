/** @jsxImportSource @opentui/solid */
/**
 * Prompt activity + layout regression suite.
 *
 * A subagent (`Reviewer Task…`) runs under a child session; the parent session
 * may still be reported `idle` while its task tool part is `running`. The input
 * area used to look frozen in that state — no spinner, no Esc hint — and a
 * parent with no width could collapse to a sliver. These tests mount the real
 * Session route on the in-memory renderer and assert the rendered frame plus
 * the textarea's actual width.
 */
import { afterEach, expect, test } from "bun:test"
import { Session } from "@/nocowboy/cli/cmd/tui/routes/session"
import { ScreenProvider } from "@/nocowboy/components/nocowboy-bars"
import { createFetch, createEventSource, json } from "../cmd/tui/sync-fixture"
import { mountHeadless, type HeadlessHarness } from "./headless-harness"

type Status = { type: "idle" | "busy" | "retry" | "offline" }

const PARENT = "ses_harness"
const CHILD = "ses_child"

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function session(id: string, parentID?: string) {
  return {
    id,
    ...(parentID ? { parentID } : {}),
    title: parentID ? "Reviewer Task" : "Harness session",
    time: { created: 1, updated: 2 },
    version: "1",
  }
}

async function mountSession(input: {
  statuses: Record<string, Status>
  child?: boolean
  parts?: unknown[]
  width?: number
}) {
  process.env["NOCOWBOY_ROUTE"] = JSON.stringify({ type: "session", sessionID: PARENT })
  const width = input.width ?? 120
  const events = createEventSource()
  const sessions = input.child ? [session(PARENT), session(CHILD, PARENT)] : [session(PARENT)]
  const assistant = {
    id: "msg_assistant",
    sessionID: PARENT,
    role: "assistant" as const,
    time: { created: 1 },
    parentID: "msg_user",
    modelID: "test-model",
    providerID: "test-provider",
    mode: "worker",
    agent: "worker",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  const calls = createFetch((url) => {
    // Russian copy: the assertions below are the wording a Russian user sees.
    if (url.pathname === "/config") return json({ lang: "ru" })
    if (url.pathname === "/session/status") return json(input.statuses)
    if (url.pathname === `/session/${PARENT}`) return json(session(PARENT))
    if (url.pathname === `/session/${PARENT}/message`) {
      return json(input.parts ? [{ info: assistant, parts: input.parts }] : [])
    }
    if (url.pathname === `/session/${PARENT}/todo`) return json([])
    if (url.pathname === `/session/${PARENT}/diff`) return json([])
    if (url.pathname === "/session") return json(sessions)
    return undefined
  })

  const harness = await mountHeadless(() => (
    <ScreenProvider>
      <Session />
    </ScreenProvider>
  ), {
    width,
    height: 40,
    input: { fetch: calls.fetch, events: events.source },
  })
  current = harness
  // Sync bootstrap is async; render until the prompt status row has settled.
  await Bun.sleep(1200)
  await harness.renderer.renderOnce()
  return { harness, frame: harness.renderer.captureCharFrame() }
}

function findTextarea(node: any): any {
  if (node?.constructor?.name === "TextareaRenderable") return node
  for (const child of node?.getChildren?.() ?? []) {
    const found = findTextarea(child)
    if (found) return found
  }
  return undefined
}

test("a busy child keeps the input animated while the parent reports idle", async () => {
  const { frame } = await mountSession({
    statuses: { [PARENT]: { type: "idle" }, [CHILD]: { type: "busy" } },
    child: true,
  })

  // Spinner frame characters (blocks style) prove the animation is mounted.
  expect(frame).toMatch(/[⬝■]/)
  // The parent reports idle, and an idle run carries no activity label: the
  // spinner and the Esc hint are the proof that the turn is live.
  expect(frame).not.toContain("Работают агенты…")
  // The Esc hint is the only way a user learns the interrupt gesture.
  expect(frame).toContain("esc")
  expect(frame).toContain("прервать")
})

test("a busy parent shows the thinking animation", async () => {
  const { frame } = await mountSession({ statuses: { [PARENT]: { type: "busy" } } })

  expect(frame).toMatch(/[⬝■]/)
  expect(frame).toContain("Думаю…")
  expect(frame).toContain("прервать")
})

test("a running task tool part keeps the animation while the session is idle", async () => {
  const { frame } = await mountSession({
    statuses: { [PARENT]: { type: "idle" } },
    parts: [
      {
        id: "prt_task",
        sessionID: PARENT,
        messageID: "msg_assistant",
        type: "tool",
        callID: "call_1",
        tool: "task",
        state: {
          status: "running",
          input: { description: "Reviewer Task", prompt: "review the diff", subagent_type: "reviewer" },
          time: { start: 1 },
        },
      },
    ],
  })

  expect(frame).toMatch(/[⬝■]/)
  // The parent reports idle and no child session is synced, so there is no
  // activity label to show — only the spinner and the Esc hint.
  expect(frame).not.toContain("Работа…")
  expect(frame).not.toContain("Думаю…")
  expect(frame).toContain("прервать")
})

test("an idle session hides the animation and the Esc hint", async () => {
  const { frame } = await mountSession({ statuses: { [PARENT]: { type: "idle" } } })

  expect(frame).not.toContain("Работа…")
  expect(frame).not.toContain("Думаю…")
  expect(frame).not.toContain("прервать")
})

test("the input box fills the content column at every width", async () => {
  for (const width of [80, 120, 160]) {
    const { harness } = await mountSession({ statuses: { [PARENT]: { type: "idle" } }, width })
    const textarea = findTextarea((harness.renderer.renderer as any).root)
    expect(textarea, `no textarea at width ${width}`).toBeDefined()
    // Border (1) + horizontal padding (2 each) + scrollbar reserve: the input
    // must never collapse to a content-sized sliver on the left.
    expect(textarea.width, `textarea width at ${width}`).toBeGreaterThanOrEqual(width - 12)
    await current?.app.dispose()
    current = undefined
  }
})

test("the right status group stays pinned right when the turn ends", async () => {
  // Live 2026-11-05: `ctrl+p команды` jumped from the right edge to the left
  // the moment a turn finished, because the idle branch rendered no first flex
  // child and space-between collapsed to a single left item.
  for (const type of ["busy", "idle"] as const) {
    const { frame } = await mountSession({ statuses: { [PARENT]: { type } }, width: 120 })
    // The shortcut glyphs come from the keymap config; the render harness does
    // not populate it, so locate the localized label instead of "ctrl+p".
    const line = frame.split("\n").find((row) => row.includes("команды"))
    expect(line, `no commands hint line in ${type} state`).toBeDefined()
    expect(line!.indexOf("команды"), `commands hint column in ${type} state`).toBeGreaterThan(60)
    await current?.app.dispose()
    current = undefined
  }
})
