/** @jsxImportSource @opentui/solid */
/**
 * Changing the default model from the Settings tab must reach the agents that
 * the prompt reads.
 *
 * The dialog used to re-fetch only the config, so the write landed in the
 * global file while `local.agent.current()` kept the startup snapshot: the user
 * picked a model, the row updated, and the session kept running the old one
 * until a restart. Both dialogs that write a model must re-read the agents.
 */
import { afterEach, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { Prompt } from "@/nocowboy/cli/cmd/tui/component/prompt"
import { usePromptRef } from "@tui/context/prompt"
import { useLocal } from "@tui/context/local"
import { icons } from "@/nocowboy/icons"
import { createEventSource, json } from "../cmd/tui/sync-fixture"
import { harnessFetch, locateGlyph, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const SESSION = "ses_harness"
const WIDTH = 140
const HEIGHT = 45
const MODEL = "anthropic/claude-sonnet-4"

type Call = { method: string; path: string; body?: string }

/** Fake server: records the wire, resolves the overlay read, applies the write. */
function server() {
  const base = harnessFetch()
  const calls: Call[] = []
  const state = { model: undefined as string | undefined }
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const url = new URL(request.url)
    const method = request.method
    const body = method === "GET" || method === "HEAD" ? undefined : await request.clone().text()
    calls.push({ method, path: url.pathname, body })

    if (url.pathname === "/config/providers") {
      return json({
        providers: [
          {
            id: "anthropic",
            name: "Anthropic",
            models: {
              "claude-sonnet-4": {
                id: "claude-sonnet-4",
                name: "Claude Sonnet 4",
                limit: { context: 200000 },
                cost: { input: 3, output: 15 },
              },
            },
          },
          {
            id: "deepseek",
            name: "DeepSeek",
            models: {
              "deepseek-flash": {
                id: "deepseek-flash",
                name: "DeepSeek Flash",
                limit: { context: 128000 },
                cost: { input: 0.1, output: 0.2 },
              },
            },
          },
        ],
        default: {},
      })
    }
    if (url.pathname === "/provider") return json({ all: [], default: {}, connected: [] })
    if (url.pathname === "/agent")
      return json([
        {
          name: "auto",
          mode: "primary",
          description: "Routes the turn",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        },
      ])
    if (url.pathname === "/config") return json({ model: state.model })
    if (url.pathname === "/global/config") return json({})
    if (url.pathname === "/config/overlay" && method === "GET") {
      return json({ targets: { global: "/tmp/nocowboy.jsonc" } })
    }
    if (url.pathname === "/config/overlay" && method === "PATCH") {
      const patch = JSON.parse(body || "{}") as { set?: { model?: string } }
      if (patch.set?.model) state.model = patch.set.model
      return json({})
    }
    return base.fetch(input, init)
  }) as typeof globalThis.fetch
  return { calls, fetch, state }
}

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

/** The session route wiring: the mounted prompt registers itself as the shared ref. */
function Root(props: { onPrompt: () => void }) {
  const promptRef = usePromptRef()
  const local = useLocal()
  onMount(() => props.onPrompt())
  return (
    <box width={WIDTH} height={HEIGHT} flexDirection="row">
      <Sidebar sessionID={SESSION} />
      <box flexDirection="column" flexGrow={1}>
        <Prompt sessionID={SESSION} ref={(ref) => promptRef.set(ref)} />
        <text>{`model-probe:${local.model.parsed().model}`}</text>
      </box>
    </box>
  )
}

/**
 * Real cell column of `glyph` on the first line that contains `needle`, so a
 * click lands on the value inside a settings row instead of its label.
 */
function locateValue(harness: HeadlessHarness, needle: string, glyph: string) {
  const frame = harness.renderer.captureSpans()
  for (let y = 0; y < frame.lines.length; y++) {
    let x = 0
    let seen = false
    for (const span of frame.lines[y]!.spans) {
      if (!seen && span.text.includes(needle)) seen = true
      const index = span.text.indexOf(glyph)
      if (seen && index >= 0) return { x: x + index, y }
      x += span.width
    }
  }
  throw new Error(`no "${glyph}" after "${needle}" in frame:\n${harness.renderer.captureCharFrame()}`)
}

async function until(harness: HeadlessHarness, predicate: () => boolean, what: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await harness.renderer.renderOnce()
    await Bun.sleep(10)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function mountSettings() {
  const fake = server()
  const events = createEventSource()
  const harness = await mountHeadless(() => <Root onPrompt={() => {}} />, {
    width: WIDTH,
    height: HEIGHT,
    input: { fetch: fake.fetch, events: events.source },
  })
  current = harness
  await waitForText(harness.renderer, "Harness session")
  const gear = locateGlyph(harness, icons.settings)
  await harness.renderer.mockMouse.click(gear.x, gear.y)
  await waitForText(harness.renderer, "Default model")
  return { harness, fake }
}

test("choosing a model in Settings writes the global config and re-fetches the agents", async () => {
  const { harness, fake } = await mountSettings()

  const row = locateValue(harness, "Default model", "[")
  await harness.renderer.mockMouse.click(row.x, row.y)
  const dialog = await waitForText(harness.renderer, "anthropic/claude-sonnet-4")

  const option = locateGlyph(harness, "anthropic/claude-sonnet-4")
  await harness.renderer.mockMouse.click(option.x, option.y)
  await until(harness, () => fake.calls.some((call) => call.method === "PATCH"), "the model write")

  const write = fake.calls.findIndex((call) => call.method === "PATCH" && call.path === "/config/overlay")
  expect(write).toBeGreaterThanOrEqual(0)
  expect(JSON.parse(fake.calls[write]!.body!)).toEqual({ scope: "global", set: { model: MODEL } })

  // The regression: the write landed, the config was re-fetched, and the agents
  // were not — so `local.agent.current()` kept the model from startup.
  await until(
    harness,
    () => fake.calls.some((call, index) => index > write && call.method === "GET" && call.path === "/agent"),
    "the agent refetch after the write",
  )
  expect(fake.state.model).toBe(MODEL)
  expect(dialog).toContain("Default model")

  // Effective-model regression: `auto` is pinned to deepseek/deepseek-flash, so a
  // default-model write is shadowed by agent.model unless the pick bridges onto
  // the running agent. The wire assertions above passed while the session stayed
  // on "DeepSeek Flash"; this one fails without the bridge.
  await until(
    harness,
    () => harness.renderer.captureCharFrame().includes("model-probe:Claude Sonnet 4"),
    "the running agent to switch to the chosen model",
  )
})
