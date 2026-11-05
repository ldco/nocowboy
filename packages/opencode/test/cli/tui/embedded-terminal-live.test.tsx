/** @jsxImportSource @opentui/solid */
/**
 * Live integration: a real PTY running lazygit inside the headless NoCowboy
 * tree. Skipped where lazygit is not installed, so CI stays hermetic.
 */
import { afterEach, expect, test } from "bun:test"
import { Match, onMount, Switch } from "solid-js"
import { ScreenProvider, BottomBar, useScreen } from "@/nocowboy/components/nocowboy-bars"
import { ExternalToolScreen } from "@/nocowboy/components/external-tool-screen"
import { which } from "@/util/which"
import { mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"
import { tmpdir } from "../../fixture/fixture"

const WIDTH = 110
const HEIGHT = 34
const hasLazygit = Boolean(which("lazygit"))

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function Harness() {
  const screen = useScreen()
  onMount(() => screen.setScreen("git"))
  return (
    <box flexDirection="column" width={WIDTH} height={HEIGHT}>
      <Switch>
        <Match when={screen.screen() === "git"}>
          <ExternalToolScreen screen="git" />
        </Match>
      </Switch>
      <BottomBar />
    </box>
  )
}

test.skipIf(!hasLazygit)("lazygit renders inside the NoCowboy tree", async () => {
  await using repo = await tmpdir({ git: true })
  current = await mountHeadless(
    () => (
      <ScreenProvider>
        <Harness />
      </ScreenProvider>
    ),
    { width: WIDTH, height: HEIGHT, input: { directory: repo.path } },
  )

  let frame = ""
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    await current.renderer.renderOnce()
    frame = current.renderer.captureCharFrame()
    if (/Status|repository|Branches|Files/.test(frame)) break
    await Bun.sleep(50)
  }
  // lazygit's own UI is inside the panel...
  expect(frame).toMatch(/Status|repository|Branches|Files/)
  // ...and the NoCowboy chrome is still there, so the tab bar stays visible.
  expect(frame).toContain("Chat")
})
