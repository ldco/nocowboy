/** @jsxImportSource @opentui/solid */
/**
 * The prompt-bar agent indicator must follow the agent that is running the
 * turn, not the value the user picked before it. These tests drive the real
 * providers, the real shortcut actions and the real sync event path, then
 * assert the captured character frame.
 */
import { afterEach, expect, test } from "bun:test"
import type { GlobalEvent } from "@nocowboy/sdk/v2"
import { onMount } from "solid-js"
import { Prompt } from "@/cli/cmd/tui/component/prompt"
import { useLocal } from "@/cli/cmd/tui/context/local"
import { createEventSource, json } from "../cmd/tui/sync-fixture"
import { harnessFetch, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const SESSION = "ses_harness"
const DIRECTORY = "/tmp/harness"
const PROJECT = "proj_test"

const agents = [
  { name: "auto", mode: "primary", description: "Routes the turn" },
  { name: "worker", mode: "primary", description: "Implements" },
  { name: "plan", mode: "primary", description: "Plans" },
]

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function fetchWithAgents() {
  const base = harnessFetch()
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === "/agent") return json(agents)
    return base.fetch(input, init)
  }) as typeof globalThis.fetch
}

let seq = 0

function status(type: "busy" | "idle"): GlobalEvent {
  return {
    directory: DIRECTORY,
    project: PROJECT,
    payload: {
      id: `evt_status_${++seq}`,
      type: "session.status",
      properties: { sessionID: SESSION, status: { type } },
    },
  } as unknown as GlobalEvent
}

/**
 * A `message.updated.1` sync event, exactly the path the server uses for every
 * assistant message. IDs stay lexicographically ascending, as MessageID does.
 */
function message(id: string, agent: string, completed?: number): GlobalEvent {
  return {
    directory: DIRECTORY,
    project: PROJECT,
    payload: {
      type: "sync",
      name: "message.updated.1",
      id: `sync_${id}`,
      seq: ++seq,
      aggregateID: "sessionID",
      data: {
        sessionID: SESSION,
        info: {
          id,
          sessionID: SESSION,
          role: "assistant",
          parentID: "msg_user",
          mode: agent,
          agent,
          time: { created: 1, completed },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: "test",
          providerID: "test",
          path: { cwd: "/tmp", root: "/tmp" },
        },
      },
    },
  } as unknown as GlobalEvent
}

type Local = ReturnType<typeof useLocal>

function Root(props: { onReady: (local: Local) => void }) {
  const local = useLocal()
  onMount(() => props.onReady(local))
  return (
    <box width={120} height={20}>
      <Prompt sessionID={SESSION} showPlaceholder={false} />
    </box>
  )
}

test("the prompt bar shows the live agent, then returns to the manual selection", async () => {
  let local!: Local
  const events = createEventSource()
  const harness = await mountHeadless(() => <Root onReady={(value) => (local = value)} />, {
    width: 120,
    height: 20,
    input: { fetch: fetchWithAgents(), events: events.source },
  })
  current = harness

  // Idle: the indicator shows the user's selection (the default agent).
  expect(await waitForText(harness.renderer, "Auto")).toContain("Auto")

  // Tab runs `local.agent.move(1)`, so the same call proves a manual choice is
  // reflected in the indicator.
  local.agent.move(1)
  expect(await waitForText(harness.renderer, "Worker")).toContain("Worker")
  local.agent.move(-1)
  expect(await waitForText(harness.renderer, "Auto")).toContain("Auto")

  // A routed turn: the server runs `worker` even though the manual selection is
  // still `auto`. Only the live message carries that switch.
  events.emit(status("busy"))
  events.emit(message("msg_a", "worker"))
  expect(await waitForText(harness.renderer, "Worker")).toContain("Worker")

  // A further hop keeps following the live agent instead of the initial value.
  events.emit(message("msg_b", "plan"))
  expect(await waitForText(harness.renderer, "Plan")).toContain("Plan")

  // The turn ends: the indicator resets to the manual selection, never sticking
  // to the last live agent.
  events.emit(message("msg_b", "plan", 2))
  events.emit(status("idle"))
  expect(await waitForText(harness.renderer, "Auto")).toContain("Auto")
})
