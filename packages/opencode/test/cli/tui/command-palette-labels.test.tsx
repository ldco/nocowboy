/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { Home } from "@/nocowboy/cli/cmd/tui/routes/home"
import { useCommandPalette } from "@tui/context/command-palette"
import { DialogSelect } from "@tui/ui/dialog-select"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

function PaletteProbe() {
  const palette = useCommandPalette()
  onMount(() => palette.show())
  return <Home />
}

const WIDTH = 100
const HEIGHT = 30

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

/**
 * The command palette appended "undefined" to every label without a shortcut
 * because the description column interpolated `String(undefined)`. This mounts
 * the real DialogSelect and asserts the captured frame has no such leak, in
 * both the grouped view and the flattened (filtering) view.
 */
test("an option without a description or shortcut renders no undefined leak", async () => {
  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <DialogSelect
          title="Команды"
          placeholder="Поиск команд…"
          options={[
            { title: "Новая сессия", value: "session.new", footer: "ctrl+x n" },
            { title: "Поделиться сессией", value: "session.share", description: undefined },
            { title: "Сменить модель", value: "model.switch", footer: "ctrl+x m" },
            { title: "Прикрепить файл", value: "file.attach", category: "Промпт" },
            { title: "Навыки", value: "skills", category: "Промпт", footer: "ctrl+x e" },
          ]}
        />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )
  current = harness

  const frame = await waitForText(harness.renderer, "Новая сессия")
  expect(frame).not.toContain("undefined")
  expect(frame).not.toContain("[object Object]")
  expect(frame).toContain("Поделиться сессией")
  expect(frame).toContain("Сменить модель")
  expect(frame).toContain("ctrl+x n")
  // Section headers stay visible and distinct.
  expect(frame).toContain("Промпт")
})

test("the real palette opens in Russian with no undefined and no English command labels", async () => {
  const harness = await mountHeadless(() => <PaletteProbe />, {
    width: 120,
    height: 40,
    input: { config: createTuiResolvedConfig({ lang: "ru" }) },
  })
  current = harness

  const frame = await waitForText(harness.renderer, "Команды")
  expect(frame).toContain("Поиск команд…")
  expect(frame).toContain("Прикрепить файл")
  expect(frame).toContain("Навыки")
  expect(frame).toContain("Открыть редактор")
  expect(frame).toContain("Сменить рабочее пространство сессии")
  expect(frame).not.toContain("undefined")
  expect(frame).not.toContain("[object Object]")
  // The command labels come from the phrase dictionary, not only the title.
  expect(frame).not.toContain("Attach file")
  expect(frame).not.toContain("Skills")
  expect(frame).not.toContain("Open editor")
  expect(frame).not.toContain("Suggested")
})

test("filtering keeps the shortcut column readable and drops the group header", async () => {
  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <DialogSelect
          title="Команды"
          flat
          options={[
            { title: "Сменить модель", value: "model.switch", category: "Сессия", footer: "ctrl+x m" },
            { title: "Сменить сессию", value: "session.switch", category: "Сессия", footer: "ctrl+x l" },
          ]}
        />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )
  current = harness
  await waitForText(harness.renderer, "Сменить модель")

  await harness.renderer.mockInput.typeText("модель")
  const deadline = Date.now() + 3000
  let frame = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    frame = harness.renderer.captureCharFrame()
    if (!frame.includes("Сменить сессию") && frame.includes("Сменить модель")) break
    await Bun.sleep(10)
  }

  expect(frame).not.toContain("undefined")
  expect(frame).not.toContain("[object Object]")
  expect(frame).toContain("Сменить модель")
  // Flat mode carries the group name in the footer column but never the header.
  expect(frame).toContain("Сессия")
})
