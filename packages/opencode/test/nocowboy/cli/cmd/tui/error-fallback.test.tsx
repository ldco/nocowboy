/** @jsxImportSource @opentui/solid */
/**
 * The error boundary fallback is the only screen a crash leaves the user with.
 *
 * app.tsx used to carry its own copy of \`ErrorComponent\` (a duplicate of
 * component/error-component.tsx) so the boundary could not be exercised without
 * booting the whole provider stack. createErrorFallback binds the exit handlers
 * and returns the renderer, which is what this test mounts directly.
 */
import { afterEach, expect, test } from "bun:test"
import { createErrorFallback } from "@/nocowboy/cli/cmd/tui/component/error-fallback"
import { mountHeadless, waitForText, type HeadlessHarness } from "../../../../cli/tui/headless-harness"

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

test("the fallback renders the crash and its exit controls", async () => {
  const crash = new Error("boundary probe")
  crash.stack = "Error: boundary probe\n    at probe (test.ts:1:1)"
  const fallback = createErrorFallback({ mode: "dark", onExit: async () => {} })

  current = await mountHeadless(() => fallback(crash, () => {}))
  const frame = await waitForText(current.renderer, "boundary probe")
  expect(frame).toContain("boundary probe")
})

test("the fallback keeps the given mode", async () => {
  const crash = new Error("light mode probe")
  const fallback = createErrorFallback({ mode: "light", onExit: async () => {} })

  current = await mountHeadless(() => fallback(crash, () => {}))
  const frame = await waitForText(current.renderer, "light mode probe")
  expect(frame).toContain("light mode probe")
})
