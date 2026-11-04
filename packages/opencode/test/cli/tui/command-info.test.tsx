/** @jsxImportSource @opentui/solid */
import { beforeEach, expect, test } from "bun:test"
import { resetI18n } from "@tui/context/i18n"
import { testRender } from "@opentui/solid"
import {
  CommandInfoView,
  type CommandInfoData,
  type CommandInfoTheme,
} from "@/nocowboy/cli/cmd/tui/component/dialog-command-info"

const THEME: CommandInfoTheme = {
  text: "#ffffff",
  textMuted: "#aaaaaa",
  accent: "#ff6800",
  backgroundElement: "#111111",
}

const WIDTH = 110
const HEIGHT = 40

function command(input: Partial<CommandInfoData> & Pick<CommandInfoData, "name">): CommandInfoData {
  return {
    description: "Review the current diff",
    template: "You are a careful reviewer. Inspect the changes and report problems.",
    hints: [],
    ...input,
  }
}

beforeEach(() => resetI18n())

test("card renders what it does, when to use, arguments, source, agent/model and the full prompt", async () => {
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <CommandInfoView
          command={command({
            name: "review",
            description: "Review the current diff",
            when: "Use before opening a pull request",
            hints: ["$ARGUMENTS", "$2"],
            source: "command",
            agent: "reviewer",
            model: "openai/gpt-5",
            template: "You are a careful reviewer. Inspect the changes and report problems.",
          })}
          theme={THEME}
          onClose={() => {}}
          onRun={() => {}}
        />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("/review")
    expect(frame).toContain("Review the current diff")
    expect(frame).toContain("When to use")
    expect(frame).toContain("Use before opening a pull request")
    expect(frame).toContain("$ARGUMENTS, $2")
    expect(frame).toContain("Command")
    expect(frame).toContain("reviewer")
    expect(frame).toContain("openai/gpt-5")
    expect(frame).toContain("Prompt preview")
    expect(frame).toContain("You are a careful reviewer")
    expect(frame).toContain("enter — run")
    expect(frame).toContain("esc — close")
  } finally {
    app.renderer.destroy()
  }
})

test("skill and MCP entries render their own source labels", async () => {
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <CommandInfoView
          command={command({ name: "deploy", source: "skill", description: "Deploy the app" })}
          theme={THEME}
        />
        <CommandInfoView
          command={command({ name: "triage", source: "mcp", description: "Triage an issue" })}
          theme={THEME}
        />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("/deploy:skill")
    expect(frame).toContain("Skill")
    expect(frame).toContain("/triage:mcp")
    expect(frame).toContain("MCP")
    // A command without a `when` hint stays readable instead of rendering blank.
    expect(frame).toContain("Not specified.")
  } finally {
    app.renderer.destroy()
  }
})

test("Esc closes the dialog", async () => {
  let closed = 0
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <CommandInfoView command={command({ name: "review" })} theme={THEME} onClose={() => closed++} />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    expect(closed).toBe(0)
    app.mockInput.pressEscape()
    // A bare ESC is ambiguous with the start of an escape sequence, so the
    // terminal parser resolves it on a short timer instead of immediately.
    const deadline = Date.now() + 1000
    while (closed === 0 && Date.now() < deadline) await Bun.sleep(5)
    await app.renderOnce()
    expect(closed).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})
