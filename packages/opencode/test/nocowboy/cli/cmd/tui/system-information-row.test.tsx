/** @jsxImportSource @opentui/solid */
/**
 * System-information row regressions.
 *
 * The bottom chrome used to render system messages in the same flex row as the
 * token statistics. A long stall/retry message wrapped there, the footer grew
 * and the whole prompt jumped when the message disappeared. These tests mount
 * the real Prompt providers and assert the rendered frame:
 * - the dedicated «Система:» row exists while idle and keeps the token row at
 *   the same vertical position when a message appears;
 * - a long retry message is truncated with «…» instead of wrapping, while the
 *   ESC hint stays visible on the same line;
 * - stall text belongs to the system row, never to the token row.
 */
import { afterEach, expect, test } from "bun:test"
import type { GlobalEvent } from "@nocowboy/sdk/v2"
import { Prompt } from "@/nocowboy/cli/cmd/tui/component/prompt"
import { createEventSource, json } from "../../../../cli/cmd/tui/sync-fixture"
import { harnessFetch, mountHeadless, waitForText, type HeadlessHarness } from "../../../../cli/tui/headless-harness"

const SESSION = "ses_harness"
const DIRECTORY = "/tmp/harness"
const PROJECT = "proj_test"

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function fetchWithRussianConfig() {
  const base = harnessFetch()
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === "/config") return json({ lang: "ru" })
    return base.fetch(input, init)
  }) as typeof globalThis.fetch
}

let seq = 0

function statusEvent(status: Record<string, unknown>): GlobalEvent {
  return {
    directory: DIRECTORY,
    project: PROJECT,
    payload: {
      id: `evt_status_${++seq}`,
      type: "session.status",
      properties: { sessionID: SESSION, status },
    },
  } as unknown as GlobalEvent
}

async function mountPrompt(width: number) {
  const events = createEventSource()
  const harness = await mountHeadless(
    () => (
      <box width={width} height={20}>
        <Prompt sessionID={SESSION} showPlaceholder={false} />
      </box>
    ),
    { width, height: 20, input: { fetch: fetchWithRussianConfig(), events: events.source } },
  )
  current = harness
  await waitForText(harness.renderer, "Система:")
  return { harness, events }
}

function lines(frame: string): string[] {
  return frame.split("\n").map((line) => line.trimEnd())
}

function findLine(frame: string, needle: string, label: string): { index: number; line: string } {
  const rows = lines(frame)
  const index = rows.findIndex((row) => row.includes(needle))
  expect(index, `${label}: no rendered row contains "${needle}" in:\n${frame}`).toBeGreaterThanOrEqual(0)
  return { index, line: rows[index]! }
}

test("the system row is reserved while idle and keeps the bottom edge fixed", async () => {
  const { harness, events } = await mountPrompt(80)

  const idle = harness.renderer.captureCharFrame()
  const idleSystem = findLine(idle, "Система:", "idle system row")
  const idleTokens = findLine(idle, "команды", "idle token row")

  // Idle reserves the row even though there is no message to show.
  expect(idleSystem.line).toContain("Система:")
  expect(idleSystem.line).not.toContain("Думаю…")

  events.emit(statusEvent({ type: "busy" }))
  const busy = await waitForText(harness.renderer, "Думаю…")
  const busySystem = findLine(busy, "Система:", "busy system row")
  const busyTokens = findLine(busy, "команды", "busy token row")

  // The message is on the system row, and the token row stays exactly where it
  // was: the reserved line means the footer cannot grow or jump.
  expect(busySystem.line).toContain("Думаю…")
  expect(busyTokens.index).toBe(idleTokens.index)
  expect(busySystem.index).toBe(idleSystem.index)
  // The system line is the last chrome row, directly under the prompt area
  // (below the token row), not wedged between the model line and the tokens.
  expect(idleSystem.index).toBeGreaterThan(idleTokens.index)
})

test("a long retry message truncates with … and keeps esc прервать visible", async () => {
  const { harness, events } = await mountPrompt(70)

  const message = `${"Очень длинное сообщение провайдера ".repeat(8)}FINAL_MARKER`
  events.emit(
    statusEvent({
      type: "retry",
      attempt: 2,
      message,
      next: Date.now() + 5000,
    }),
  )

  const frame = await waitForText(harness.renderer, "прервать")
  const system = findLine(frame, "Система:", "retry system row")

  // One physical line: the message is truncated by the renderer with an
  // ellipsis and cannot push the ESC hint off-screen or onto a second row.
  expect(system.line).toContain("esc")
  expect(system.line).toContain("прервать")
  expect(system.line).toContain("…")
  expect(system.line).not.toContain("FINAL_MARKER")

  // Nothing of the message leaked into the token row.
  const tokens = findLine(frame, "команды", "retry token row")
  expect(tokens.line).not.toContain("Очень длинное")
  expect(tokens.line).not.toContain("прервать")
})

test("stall text renders in the system row, not in the token row", async () => {
  const { harness, events } = await mountPrompt(120)

  events.emit(
    statusEvent({
      type: "busy",
      stall: {
        phase: "between-events",
        message: "provider is silent",
        stalled_at: Date.now(),
        budget_ms: 60_000,
      },
    }),
  )

  const frame = await waitForText(harness.renderer, "Провайдер перестал отвечать")
  const system = findLine(frame, "Система:", "stall system row")
  const tokens = findLine(frame, "команды", "stall token row")

  expect(system.line).toContain("Провайдер перестал отвечать")
  expect(system.line).toContain("прерывание через")
  expect(system.line).toContain("esc")
  expect(tokens.line).not.toContain("Провайдер")
  expect(tokens.line).not.toContain("прерывание")
  expect(system.index).toBeGreaterThan(tokens.index)
})
