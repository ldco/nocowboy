/** @jsxImportSource @opentui/solid */
/**
 * Bottom-chrome layout regressions.
 *
 * The prompt footer is two fixed-height rows:
 * - the TOKEN row carries the live run status on the left (spinner,
 *   «Думаю…»/«Работа…», «esc прервать») and the statistics / command hints on
 *   the right;
 * - the SYSTEM row carries «Система:» plus stall/retry/notice messages and is
 *   always exactly one physical line tall.
 *
 * These tests mount the real Prompt providers and assert the rendered frame:
 * - idle reserves the system row under the token row;
 * - busy moves «Думаю…» and «esc прервать» to the token row, never the system
 *   row, without moving either row;
 * - a long retry message is truncated with «…» on the system row and cannot
 *   grow the footer or leak into the token row;
 * - stall text belongs to the system row while the run status stays above.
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

function frameHeight(frame: string): number {
  return lines(frame).length
}

function findLine(frame: string, needle: string, label: string): { index: number; line: string } {
  const rows = lines(frame)
  const index = rows.findIndex((row) => row.includes(needle))
  expect(index, `${label}: no rendered row contains "${needle}" in:\n${frame}`).toBeGreaterThanOrEqual(0)
  return { index, line: rows[index]! }
}

test("the system row is reserved under the token row while idle", async () => {
  const { harness } = await mountPrompt(80)

  const idle = harness.renderer.captureCharFrame()
  const idleSystem = findLine(idle, "Система:", "idle system row")
  const idleTokens = findLine(idle, "команды", "idle token row")

  // Idle reserves the row even though there is no message to show, and the
  // run status is not there: it belongs to the token row.
  expect(idleSystem.line).toContain("Система:")
  expect(idleSystem.line).not.toContain("Думаю…")
  expect(idleSystem.line).not.toContain("esc")

  // The system line is the last chrome row, directly below the token row.
  expect(idleSystem.index).toBeGreaterThan(idleTokens.index)
})

test("busy puts «Думаю…» and esc on the token row without moving either row", async () => {
  const { harness, events } = await mountPrompt(80)

  const idle = harness.renderer.captureCharFrame()
  const idleSystem = findLine(idle, "Система:", "idle system row")
  const idleTokens = findLine(idle, "команды", "idle token row")

  events.emit(statusEvent({ type: "busy" }))
  const busy = await waitForText(harness.renderer, "Думаю…")
  const busySystem = findLine(busy, "Система:", "busy system row")
  const busyTokens = findLine(busy, "команды", "busy token row")

  // Run status lives on the token row now.
  expect(busyTokens.line).toContain("Думаю…")
  expect(busyTokens.line).toContain("esc")
  expect(busyTokens.line).toContain("прервать")
  // The system row stays empty.
  expect(busySystem.line).not.toContain("Думаю…")
  expect(busySystem.line).not.toContain("esc")

  // Neither row grew or moved: the footer is fixed.
  expect(busyTokens.index).toBe(idleTokens.index)
  expect(busySystem.index).toBe(idleSystem.index)
  expect(frameHeight(busy)).toBe(frameHeight(idle))
})

test("a long retry message truncates on the system row while esc прервать stays on the token row", async () => {
  const { harness, events } = await mountPrompt(70)

  const idle = harness.renderer.captureCharFrame()
  const idleSystem = findLine(idle, "Система:", "idle system row")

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
  const tokens = findLine(frame, "команды", "retry token row")

  // The message is truncated with «…» on the system row and cannot wrap.
  expect(system.line).toContain("…")
  expect(system.line).not.toContain("FINAL_MARKER")
  // The ESC hint moved to the token row, so the system row has no abort hint.
  expect(system.line).not.toContain("esc")
  expect(system.line).not.toContain("прервать")
  expect(tokens.line).toContain("esc")
  expect(tokens.line).toContain("прервать")

  // Nothing of the provider message leaked into the token row.
  expect(tokens.line).not.toContain("Очень длинное")

  // Exactly one physical line: the footer does not grow and the system row
  // keeps its vertical position despite the long message.
  expect(frameHeight(frame)).toBe(frameHeight(idle))
  expect(system.index).toBe(idleSystem.index)
})

test("stall text renders in the system row while the run status stays on the token row", async () => {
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
  expect(system.line).not.toContain("esc")
  expect(tokens.line).toContain("Думаю…")
  expect(tokens.line).toContain("esc")
  expect(system.index).toBeGreaterThan(tokens.index)
})
