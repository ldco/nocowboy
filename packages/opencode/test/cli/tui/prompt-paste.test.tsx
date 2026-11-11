/** @jsxImportSource @opentui/solid */
/**
 * The prompt must accept input after a session resume.
 *
 * 2026-11-11: a harness restart resumed a session, the TUI rendered, and for 42
 * minutes not a single `session.prompt` reached the server — bracketed paste
 * neither appeared in the input nor submitted. Two halves of that path are
 * covered here: the paste lands in the textarea and Enter turns it into a
 * request, and the consent modal that owns the keyboard can be dismissed.
 */
import { afterEach, expect, test } from "bun:test"
import { Session } from "@/nocowboy/cli/cmd/tui/routes/session"
import { ScreenProvider } from "@/nocowboy/components/nocowboy-bars"
import { icons } from "@/nocowboy/icons"
import { createEventSource, createFetch, json } from "../cmd/tui/sync-fixture"
import { mountHeadless, type HeadlessHarness, waitForText } from "./headless-harness"

const PARENT = "ses_harness"
const MESSAGE = "pasted after a restart"
const CONSENT = "Согласие на обработку данных"

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
  delete process.env["NOCOWBOY_ROUTE"]
})

function session(id: string) {
  return { id, title: "Harness session", time: { created: 1, updated: 2 }, version: "1" }
}

const provider = {
  id: "test",
  name: "Test",
  models: { m: { id: "m", name: "Model", capabilities: { input: { text: true } } } },
}

function recordingFetch(inner: typeof fetch, writes: string[]) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined
    const url = new URL(request ? request.url : String(input))
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase()
    if (method !== "GET" && url.pathname.startsWith("/session/")) {
      const body = init?.body
        ? String(init.body)
        : request
          ? await request.clone().text()
          : ""
      writes.push(`${method} ${url.pathname} ${body}`)
    }
    return inner(input as RequestInfo, init)
  }) as typeof fetch
}

function sessionFetch(_submitted: string[]) {
  return (url: URL) => {
    if (url.pathname === "/config") return json({ lang: "ru" })
    if (url.pathname === "/agent") {
      return json([{ name: "auto", mode: "primary", hidden: false, model: { providerID: "test", modelID: "m" } }])
    }
    if (url.pathname === "/provider") {
      return json({ all: [provider], default: { test: "m" }, connected: ["test"] })
    }
    if (url.pathname === "/config/providers") {
      return json({ providers: [provider], default: { test: "m" } })
    }
    if (url.pathname === "/session/status") return json({ [PARENT]: { type: "idle" } })
    if (url.pathname === "/session") return json([session(PARENT)])
    if (url.pathname === `/session/${PARENT}`) return json(session(PARENT))
    if (url.pathname === `/session/${PARENT}/message`) return json([])
    if (url.pathname === `/session/${PARENT}/todo`) return json([])
    if (url.pathname === `/session/${PARENT}/diff`) return json([])
    return undefined
  }
}

test(
  "a bracketed paste lands in the prompt and Enter submits it on the session route",
  async () => {
    process.env["NOCOWBOY_ROUTE"] = JSON.stringify({ type: "session", sessionID: PARENT })
    const events = createEventSource()
    const writes: string[] = []
    const calls = createFetch(sessionFetch([]))
    const fetch = recordingFetch(calls.fetch, writes)
    const harness = await mountHeadless(
      () => (
        <ScreenProvider>
          <Session />
        </ScreenProvider>
      ),
      { input: { fetch, events: events.source } },
    )
    current = harness

    await waitForText(harness.renderer, icons.paste, 10_000)
    // Typing first proves the textarea owns the keyboard before the paste case.
    await harness.renderer.mockInput.typeText("typed ")
    await harness.renderer.renderOnce()
    expect(harness.renderer.captureCharFrame()).toContain("typed")

    await harness.renderer.mockInput.pasteBracketedText(MESSAGE)
    // The insert requests a render from a zero timeout; give that tick a turn.
    await Bun.sleep(20)
    await harness.renderer.renderOnce()
    const pasted = harness.renderer.captureCharFrame()
    expect(pasted, `the paste must be visible in the prompt. Screen:\n${pasted}`).toContain(MESSAGE)

    harness.renderer.mockInput.pressEnter()
    const deadline = Date.now() + 5000
    while (writes.length === 0 && Date.now() < deadline) {
      await harness.renderer.renderOnce()
      await Bun.sleep(10)
    }
    expect(writes.length, "Enter must turn the pasted text into a prompt request").toBe(1)
    expect(writes[0]).toStartWith(`POST /session/${PARENT}/message`)
    expect(writes[0], "the request carries the pasted text").toContain(MESSAGE)
  },
  30_000,
)

test(
  "the 152-ФЗ consent modal owns the keyboard until dismissed, then the prompt works",
  async () => {
    process.env["NOCOWBOY_ROUTE"] = JSON.stringify({ type: "session", sessionID: PARENT })
    const events = createEventSource()
    const submitted: string[] = []
    const calls = createFetch(sessionFetch(submitted))
    const harness = await mountHeadless(undefined, {
      input: { fetch: calls.fetch, events: events.source },
    })
    current = harness

    // A fresh test state directory has no consent flag, so the modal appears.
    const withModal = await waitForText(harness.renderer, CONSENT, 10_000)
    expect(withModal).toContain(CONSENT)

    harness.renderer.mockInput.pressEscape()
    const deadline = Date.now() + 5000
    let frame = withModal
    while (frame.includes(CONSENT) && Date.now() < deadline) {
      await harness.renderer.renderOnce()
      frame = harness.renderer.captureCharFrame()
      await Bun.sleep(10)
    }
    expect(frame, `Escape must close the consent modal. Screen:\n${frame}`).not.toContain(CONSENT)

    // The prompt reclaims focus once the dialog stack is empty.
    await waitForText(harness.renderer, icons.paste, 10_000)
    await Bun.sleep(50)
    await harness.renderer.renderOnce()

    await harness.renderer.mockInput.pasteBracketedText(MESSAGE)
    await Bun.sleep(20)
    await harness.renderer.renderOnce()
    const pasted = harness.renderer.captureCharFrame()
    expect(pasted, `after dismissal the prompt takes the paste. Screen:\n${pasted}`).toContain(MESSAGE)
  },
  30_000,
)
